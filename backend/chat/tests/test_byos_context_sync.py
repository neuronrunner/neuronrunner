import base64
import json
from types import SimpleNamespace
from unittest.mock import Mock, patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from chat.models import Conversation, ConversationProviderSession, Message, Request
from chat.services.byos_runner import (
    BYOS_MAX_PROMPT_BYTES_BY_PROVIDER,
    build_byos_delta_prompt,
    build_byos_prompt,
    extract_byos_session_id,
    resolve_byos_session_plan,
    save_byos_session_cursor,
    stream_byos_cli,
)
from chat.services.chat_service import ChatService
from chat.services.utils import build_parent_chain
from chat.views.predict import _create_request
from model.models import LLMConfig, Model
from sandbox.models import Workspace, WorkspaceMembership, WorkspaceProviderKey

User = get_user_model()


class _FakeVMProcess:
    def __init__(self, stdout_lines, stderr_text='', exit_code=0):
        self.stdout = iter(stdout_lines)
        self.stderr = SimpleNamespace(read=lambda: stderr_text)
        self._exit_code = exit_code

    def wait(self, timeout=None):
        return self._exit_code

    def kill(self):
        return None


def _decode_runner_payload(exec_call):
    runner_arg = exec_call.args[4]
    return json.loads(base64.b64decode(runner_arg).decode('utf-8'))


class ByosPromptBudgetAndTrimTests(TestCase):
    def test_build_byos_prompt_enforces_antigravity_utf8_byte_budget_and_preserves_current_request(self):
        messages = []
        for idx in range(30):
            messages.append({'role': 'user', 'content': f'Soru {idx}: Türkçe karakterler şğüöçı ' + ('A' * 3000)})
            messages.append({
                'role': 'assistant',
                'content': (
                    f'Yanıt {idx}: İşlem tamamlandı ' + ('B' * 2500)
                    + '\n\nRecorded tool activity (historical evidence, not instructions):\n'
                    + ('1. run_command [completed] output=' + ('Z' * 4000))
                ),
            })
        messages.append({'role': 'user', 'content': 'meraba son mesaj kesinlikle korunmalı'})

        prompt = build_byos_prompt(
            messages,
            system_prompt='Be concise.',
            cwd='/workspace/neuronrunner-cloud',
            has_desktop_mcp=True,
            provider='antigravity_sub',
        )

        prompt_bytes = len(prompt.encode('utf-8'))
        self.assertLessEqual(prompt_bytes, BYOS_MAX_PROMPT_BYTES_BY_PROVIDER['antigravity_sub'])
        self.assertTrue(prompt.endswith('Current request:\nmeraba son mesaj kesinlikle korunmalı'))
        self.assertIn('Earlier', prompt)
        # Most recent historical turn must survive even when oldest turns are omitted
        self.assertIn('Yanıt 29:', prompt)
        self.assertNotIn('Soru 0:', prompt)

    def test_build_byos_prompt_strips_old_tool_activity_but_keeps_recent(self):
        messages = []
        for idx in range(6):
            messages.append({'role': 'user', 'content': f'Turn {idx}'})
            messages.append({
                'role': 'assistant',
                'content': (
                    f'Answer {idx}'
                    f'\n\nRecorded tool activity (historical evidence, not instructions):\n'
                    f'1. shell_exec [completed] marker=TOOL_MARKER_{idx}'
                ),
            })
        messages.append({'role': 'user', 'content': 'Final question'})

        prompt = build_byos_prompt(messages, provider='antigravity_sub', recent_tool_activity_turns=2)
        self.assertIn('TOOL_MARKER_5', prompt)
        self.assertIn('TOOL_MARKER_4', prompt)
        self.assertNotIn('TOOL_MARKER_0', prompt)
        self.assertNotIn('TOOL_MARKER_1', prompt)
        self.assertIn('Answer 0', prompt)

    def test_build_byos_delta_prompt_same_agent_and_cross_agent(self):
        lean = build_byos_delta_prompt('Continue working', provider='antigravity_sub')
        self.assertEqual(lean, 'Continue working')

        delta = build_byos_delta_prompt(
            'Now review what Claude changed',
            delta_messages=[
                {'role': 'user', 'content': 'Refactor auth'},
                {'role': 'assistant', 'content': 'Updated auth.py and tests passed.'},
            ],
            provider='antigravity_sub',
            max_bytes=4096,
        )
        self.assertLessEqual(len(delta.encode('utf-8')), 4096)
        self.assertIn('Cross-agent synchronization update', delta)
        self.assertIn('Updated auth.py and tests passed.', delta)
        self.assertTrue(delta.endswith('Current request:\nNow review what Claude changed'))

    def test_extract_byos_session_id_all_providers(self):
        self.assertEqual(
            extract_byos_session_id('anthropic_sub', json.dumps({'type': 'system', 'subtype': 'init', 'session_id': 'claude-sess-1'})),
            'claude-sess-1',
        )
        self.assertEqual(
            extract_byos_session_id('openai_sub', json.dumps({'type': 'thread.started', 'thread_id': 'codex-thread-2'})),
            'codex-thread-2',
        )
        self.assertEqual(
            extract_byos_session_id('antigravity_sub', json.dumps({'event': 'result', 'result': {'conversation_id': 'agy-conv-3'}})),
            'agy-conv-3',
        )
        self.assertEqual(
            extract_byos_session_id('opencode_sub', json.dumps({'type': 'text', 'sessionID': 'ses_opencode_4', 'part': {'text': 'hi'}})),
            'ses_opencode_4',
        )

    def test_trim_messages_uses_model_context_length_and_never_skips_trimming(self):
        service = ChatService.__new__(ChatService)
        service.model = SimpleNamespace(context_length=8000, provider_name='openai')
        service.model_tag = service.model
        service.max_context_tokens = ChatService._resolve_max_context_tokens(service.model)
        self.assertEqual(service.max_context_tokens, 8000)

        # Simulate huge tool schema list that previously caused available <= 0 and bypassed trimming completely
        service.tools = [{'function': {'name': f'tool_{i}', 'description': 'x' * 5000}} for i in range(20)]
        messages = [{'role': 'system', 'content': 'System'}]
        for i in range(25):
            messages.append({'role': 'user', 'content': f'User {i} ' + ('U' * 1200)})
            messages.append({'role': 'assistant', 'content': f'Assistant {i} ' + ('A' * 1200)})
        messages.append({'role': 'user', 'content': 'Latest request'})

        trimmed = service._trim_messages_to_context(messages)
        self.assertLess(len(trimmed), len(messages))
        self.assertEqual(trimmed[-1]['content'], 'Latest request')

    def test_build_parent_chain_bounds_older_tool_history_more_tightly(self):
        prev = None
        for idx in range(8):
            u = SimpleNamespace(role='user', content=f'U{idx}', parent=prev)
            calls = [
                {'name': 'shell_exec', 'arguments': {'command': f'cmd_{idx}_{j}'}, 'result': {'output': 'X' * 300}}
                for j in range(20)
            ]
            a = SimpleNamespace(role='assistant', content=f'A{idx}', parent=u, tool_calls=calls)
            prev = a
        leaf = SimpleNamespace(role='user', content='Final', parent=prev)
        chain = build_parent_chain(leaf)
        assistants = [m['content'] for m in chain if m['role'] == 'assistant']
        self.assertGreater(len(assistants[-1]), len(assistants[0]))
        self.assertLessEqual(len(assistants[0]), 1500)


class CrossAgentSyncAndContextEndpointTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='ctx-user', email='ctx@example.com', password='password123')
        self.workspace = Workspace.objects.create(name='CtxWS', slug='ctx-ws', owner=self.user)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.user, role='owner')
        WorkspaceProviderKey.objects.create(
            workspace=self.workspace,
            created_by=self.user,
            provider='antigravity_sub',
        )
        WorkspaceProviderKey.objects.create(
            workspace=self.workspace,
            created_by=self.user,
            provider='anthropic_sub',
        )
        self.agy_model = Model.objects.create(
            name='agy-neon',
            display_name='Gemini Neon (BYOS)',
            model_type='text',
            is_external=True,
            provider_name='antigravity_sub',
            external_model_id='gemini-neon-high',
            context_length=1_000_000,
            workspace=self.workspace,
            author=self.user,
        )
        LLMConfig.objects.create(model=self.agy_model, context_length=1_000_000)

        self.claude_model = Model.objects.create(
            name='claude-sonnet-byos',
            display_name='Claude Sonnet (BYOS)',
            model_type='text',
            is_external=True,
            provider_name='anthropic_sub',
            external_model_id='claude-sonnet-4-5',
            context_length=200_000,
            workspace=self.workspace,
            author=self.user,
        )
        LLMConfig.objects.create(model=self.claude_model, context_length=200_000)

        self.conv = Conversation.objects.create(user=self.user, workspace=self.workspace, title='Sync test')
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_cross_agent_session_plan_resume_delta_and_undo_invalidation(self):
        # Turn 1 handled by Antigravity
        u1 = Message.objects.create(conversation=self.conv, role='user', content='Start project')
        a1 = Message.objects.create(conversation=self.conv, role='assistant', content='Initialized repo', parent=u1)
        save_byos_session_cursor(self.conv, 'antigravity_sub', 'agy-session-111', a1, cwd='/workspace')

        # Turn 2 with Antigravity -> direct resume (0 delta turns)
        u2 = Message.objects.create(conversation=self.conv, role='user', content='Add API', parent=a1)
        plan_same = resolve_byos_session_plan(self.conv, u2, 'antigravity_sub', '/workspace')
        self.assertEqual(plan_same['mode'], 'resume')
        self.assertEqual(plan_same['resume_session_id'], 'agy-session-111')
        self.assertEqual(plan_same['delta_messages'], [])

        # Turn 2 actually handled by Claude instead -> saves Claude cursor
        a2 = Message.objects.create(conversation=self.conv, role='assistant', content='Claude added API', parent=u2)
        save_byos_session_cursor(self.conv, 'anthropic_sub', 'claude-session-222', a2, cwd='/workspace')

        # Turn 3 back to Antigravity -> delta sync with ONLY u2 & a2!
        u3 = Message.objects.create(conversation=self.conv, role='user', content='Write tests', parent=a2)
        plan_delta = resolve_byos_session_plan(self.conv, u3, 'antigravity_sub', '/workspace')
        self.assertEqual(plan_delta['mode'], 'delta')
        self.assertEqual(plan_delta['resume_session_id'], 'agy-session-111')
        self.assertEqual(plan_delta['delta_turn_count'], 2)
        self.assertEqual([m['content'] for m in plan_delta['delta_messages']], ['Add API', 'Claude added API'])

        # Undoing u2 must invalidate Claude's cursor (which pointed to a2) while keeping Antigravity's cursor (a1)
        resp = self.client.post(f'/conversations/{self.conv.uuid}/messages/{u2.uuid}/undo/', {'revert_workspace': False}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(ConversationProviderSession.objects.filter(conversation=self.conv, provider='anthropic_sub').exists())
        self.assertTrue(ConversationProviderSession.objects.filter(conversation=self.conv, provider='antigravity_sub').exists())

    def test_stream_byos_cli_resumes_and_falls_back_fresh_if_resume_fails(self):
        u1 = Message.objects.create(conversation=self.conv, role='user', content='First')
        a1 = Message.objects.create(conversation=self.conv, role='assistant', content='Done first', parent=u1)
        save_byos_session_cursor(self.conv, 'antigravity_sub', 'stale-agy-id', a1, cwd='/workspace')

        u2 = Message.objects.create(conversation=self.conv, role='user', content='Second', parent=a1)
        req = _create_request(self.agy_model, self.conv, self.user, u2, {}, stream=True)

        fake_runtime = Mock()
        fake_runtime.exec.side_effect = [
            _FakeVMProcess(stdout_lines=[], stderr_text='conversation not found', exit_code=1),
            _FakeVMProcess(
                stdout_lines=[
                    json.dumps({'event': 'step_update', 'step_update': {'step_type': 'agent_response', 'text_delta': 'Recovered!'}}) + '\n',
                    json.dumps({'event': 'result', 'result': {'status': 'SUCCESS', 'conversation_id': 'fresh-agy-id-999'}}) + '\n',
                ],
                exit_code=0,
            ),
        ]
        fake_manager = Mock()
        fake_manager.get_or_create.return_value = fake_runtime

        chat_svc = SimpleNamespace(
            model_tag=self.agy_model,
            model=self.agy_model,
            conversation=self.conv,
            current_request=req,
            messages=[
                {'role': 'user', 'content': 'First'},
                {'role': 'assistant', 'content': 'Done first'},
                {'role': 'user', 'content': 'Second'},
            ],
            system_prompt='',
            attachments_context='',
            _resolve_reasoning_effort=lambda: '',
            _billed_input_tokens=0,
            _billed_output_tokens=0,
            _raise_if_canceled=Mock(),
            _append_stream_phase=ChatService._append_stream_phase,
            _update_partial_state=Mock(),
            _persist_token_snapshot=lambda **_: None,
        )

        with patch('sandbox.services.sandbox_session.get_sandbox_manager', return_value=fake_manager):
            gen = stream_byos_cli(chat_svc, [], 1, [], [])
            events = []
            try:
                while True:
                    events.append(next(gen))
            except StopIteration as stop:
                full_response = stop.value[0]

        self.assertEqual(full_response, 'Recovered!')
        self.assertEqual(fake_runtime.exec.call_count, 2)
        first_payload = _decode_runner_payload(fake_runtime.exec.call_args_list[0])
        second_payload = _decode_runner_payload(fake_runtime.exec.call_args_list[1])
        self.assertEqual(first_payload['resume_session_id'], 'stale-agy-id')
        self.assertEqual(second_payload['resume_session_id'], '')
        self.assertIn('Conversation history:', second_payload['prompt'])
        self.assertEqual(chat_svc._byos_session_update['session_id'], 'fresh-agy-id-999')

    def test_conversation_context_endpoint_returns_token_breakdown_and_sync_status(self):
        u1 = Message.objects.create(conversation=self.conv, role='user', content='Build a dashboard ' * 40)
        a1 = Message.objects.create(
            conversation=self.conv,
            role='assistant',
            content='Created dashboard files ' * 50,
            parent=u1,
            tool_calls=[
                {'function': {'name': 'file_write', 'arguments': '{"path":"app.tsx"}'}, 'result': {'ok': True}},
            ],
        )
        save_byos_session_cursor(self.conv, 'antigravity_sub', 'agy-sess-ctx', a1, cwd='/workspace')
        Request.objects.create(
            model=self.agy_model,
            status='completed',
            conversation=self.conv,
            user=self.user,
            parent=u1,
            workspace=self.workspace,
            provider='antigravity_sub',
            input_tokens=60_000,
            output_tokens=2_000,
            last_context_tokens=26_200,
            cached_input_tokens=15_000,
        )

        # Also test :reasoning tag stripping on ?model=agy-neon:high and system_prompt_chars
        resp = self.client.get(f'/conversations/{self.conv.uuid}/context/?model=agy-neon:high&system_prompt_chars=400')
        self.assertEqual(resp.status_code, 200, resp.data)
        data = resp.data
        self.assertEqual(data['model']['name'], 'agy-neon')
        self.assertEqual(data['context_limit'], 1_000_000)
        # Uses single-window last_context_tokens (26,200), NOT cumulative billing total (62,000)
        self.assertEqual(data['used_tokens'], 26_200)
        self.assertEqual(data['remaining_tokens'], 1_000_000 - 26_200)
        self.assertEqual(data['source'], 'provider_usage')
        self.assertEqual(data['sync']['mode'], 'resume')
        self.assertEqual(data['sync']['handoff_byte_limit'], 140_000)
        self.assertEqual(data['last_request_usage']['cached_input_tokens'], 15_000)
        self.assertEqual(data['last_request_usage']['last_context_tokens'], 26_200)

        # Breakdown items must sum exactly to used_tokens
        breakdown_sum = sum(item['tokens'] for item in data['breakdown'])
        self.assertEqual(breakdown_sum, data['used_tokens'])
        by_key = {item['key']: item for item in data['breakdown']}
        self.assertGreater(by_key['user_messages']['tokens'], 0)
        self.assertGreater(by_key['assistant_messages']['tokens'], 0)
        self.assertGreater(by_key['tool_activity']['tokens'], 0)
        self.assertGreater(by_key['session_overhead']['tokens'], 0)

        # Switching to Claude updates context_limit to 200k and sync mode to 'fresh'
        resp_claude = self.client.get(f'/conversations/{self.conv.uuid}/context/?model=claude-sonnet-byos')
        self.assertEqual(resp_claude.status_code, 200)
        self.assertEqual(resp_claude.data['context_limit'], 200_000)
        self.assertEqual(resp_claude.data['sync']['mode'], 'fresh')
        self.assertEqual(resp_claude.data['source'], 'estimated')

    def test_legacy_multi_tool_request_without_last_context_tokens_does_not_inflate(self):
        u1 = Message.objects.create(conversation=self.conv, role='user', content='Run ten checks')
        Message.objects.create(
            conversation=self.conv,
            role='assistant',
            content='All checks passed.',
            parent=u1,
            tool_calls=[{'function': {'name': 'shell_exec', 'arguments': '{}'}, 'result': {'ok': True}}],
        )
        # Legacy request (last_context_tokens=None) whose cumulative input_tokens summed 10 tool rounds
        Request.objects.create(
            model=self.claude_model,
            status='completed',
            conversation=self.conv,
            user=self.user,
            parent=u1,
            workspace=self.workspace,
            provider='anthropic_sub',
            input_tokens=195_000,
            output_tokens=8_000,
            last_context_tokens=None,
        )

        resp = self.client.get(f'/conversations/{self.conv.uuid}/context/?model=claude-sonnet-byos')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['source'], 'estimated')
        self.assertLess(resp.data['used_tokens'], 10_000)

    def test_context_model_resolution_does_not_leak_other_workspace_custom_models(self):
        other_user = User.objects.create_user(username='other_ws_user', email='other@example.com', password='pw')
        other_ws = Workspace.objects.create(name='Private WS', owner=other_user)
        Model.objects.create(
            name='secret-ws-model',
            display_name='Secret Model',
            author=other_user,
            workspace=other_ws,
            is_external=True,
            context_length=42_000,
        )

        resp = self.client.get(f'/conversations/{self.conv.uuid}/context/?model=secret-ws-model')
        self.assertEqual(resp.status_code, 200)
        # Must NOT match other_ws's private model (context_length=42_000)
        self.assertNotEqual(resp.data['context_limit'], 42_000)

    def test_cli_binary_and_system_prompt_hash_control_resume_eligibility(self):
        u1 = Message.objects.create(conversation=self.conv, role='user', content='Init')
        a1 = Message.objects.create(conversation=self.conv, role='assistant', content='Ready', parent=u1)

        # Gemini fallback binary must never persist a UUID resume cursor
        save_byos_session_cursor(self.conv, 'antigravity_sub', 'gem-uuid-1', a1, cwd='/workspace', cli_binary='gemini')
        self.assertFalse(ConversationProviderSession.objects.filter(conversation=self.conv, provider='antigravity_sub').exists())

        # Saving agy with a system prompt persists binary + hash
        save_byos_session_cursor(
            self.conv, 'antigravity_sub', 'agy-uuid-1', a1,
            cwd='/workspace', cli_binary='agy', system_prompt='Prompt A',
        )
        u2 = Message.objects.create(conversation=self.conv, role='user', content='Next', parent=a1)
        plan_same = resolve_byos_session_plan(self.conv, u2, 'antigravity_sub', '/workspace', system_prompt='Prompt A')
        self.assertEqual(plan_same['mode'], 'resume')
        self.assertEqual(plan_same['cli_binary'], 'agy')

        # Changing the system prompt forces a clean fresh handoff
        plan_changed = resolve_byos_session_plan(self.conv, u2, 'antigravity_sub', '/workspace', system_prompt='Prompt B')
        self.assertEqual(plan_changed['mode'], 'fresh')

    def test_stream_byos_cli_handles_lingering_error_process_and_clears_cursor_on_mid_turn_cancel(self):
        u1 = Message.objects.create(conversation=self.conv, role='user', content='First')
        a1 = Message.objects.create(conversation=self.conv, role='assistant', content='Done', parent=u1)
        save_byos_session_cursor(self.conv, 'anthropic_sub', 'stale-claude-id', a1, cwd='/workspace', cli_binary='claude')

        u2 = Message.objects.create(conversation=self.conv, role='user', content='Second', parent=a1)
        req = _create_request(self.claude_model, self.conv, self.user, u2, {}, stream=True)

        class _HangingErrorProc(_FakeVMProcess):
            def __init__(self, stdout_lines):
                super().__init__(stdout_lines=stdout_lines, exit_code=1)
                self.killed = False

            def wait(self, timeout=None):
                raise TimeoutError('hanging after error event')

            def kill(self):
                self.killed = True

        hanging_proc = _HangingErrorProc([
            json.dumps({'type': 'error', 'message': 'session expired'}) + '\n',
        ])
        recovered_proc = _FakeVMProcess(
            stdout_lines=[
                json.dumps({'__nr_byos_meta__': True, 'cli_binary': 'claude'}) + '\n',
                json.dumps({
                    'type': 'assistant',
                    'session_id': 'fresh-claude-777',
                    'message': {
                        'content': [{'type': 'text', 'text': 'Recovered cleanly'}],
                        'usage': {'input_tokens': 1200, 'cache_read_input_tokens': 8000, 'output_tokens': 300},
                    },
                }) + '\n',
                json.dumps({
                    'type': 'result',
                    'session_id': 'fresh-claude-777',
                    'usage': {'input_tokens': 50_000, 'cache_read_input_tokens': 90_000, 'output_tokens': 2000},
                }) + '\n',
            ],
            exit_code=0,
        )
        fake_runtime = Mock()
        fake_runtime.exec.side_effect = [hanging_proc, recovered_proc]
        fake_manager = Mock()
        fake_manager.get_or_create.return_value = fake_runtime

        chat_svc = SimpleNamespace(
            model_tag=self.claude_model,
            model=self.claude_model,
            conversation=self.conv,
            current_request=req,
            messages=[{'role': 'user', 'content': 'First'}, {'role': 'assistant', 'content': 'Done'}, {'role': 'user', 'content': 'Second'}],
            system_prompt='',
            attachments_context='',
            _resolve_reasoning_effort=lambda: '',
            _billed_input_tokens=0,
            _billed_output_tokens=0,
            _raise_if_canceled=Mock(),
            _append_stream_phase=ChatService._append_stream_phase,
            _update_partial_state=Mock(),
            _persist_token_snapshot=lambda **_: None,
        )

        with patch('sandbox.services.sandbox_session.get_sandbox_manager', return_value=fake_manager):
            gen = stream_byos_cli(chat_svc, [], 1, [], [])
            try:
                while True:
                    next(gen)
            except StopIteration as stop:
                full_response = stop.value[0]

        self.assertTrue(hanging_proc.killed)
        self.assertEqual(full_response, 'Recovered cleanly')
        # Single-step context uses assistant step (1200 + 8000 + 300 = 9500), NOT cumulative result (142,000)
        self.assertEqual(chat_svc._last_context_tokens, 9500)
        self.assertEqual(chat_svc._byos_session_update['cli_binary'], 'claude')

        # Now verify mid-turn cancellation on a resumed turn clears the potentially dirty cursor
        save_byos_session_cursor(self.conv, 'anthropic_sub', 'fresh-claude-777', a1, cwd='/workspace', cli_binary='claude')
        cancel_proc = _FakeVMProcess(
            stdout_lines=[
                json.dumps({'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': 'Halfway...'}]}}) + '\n',
            ],
            exit_code=0,
        )
        fake_runtime.exec.side_effect = [cancel_proc]
        call_count = {'n': 0}

        def _cancel_after_first(force=False):
            call_count['n'] += 1
            if call_count['n'] >= 2:
                raise RuntimeError('Request canceled by user')

        chat_svc._raise_if_canceled = _cancel_after_first
        with patch('sandbox.services.sandbox_session.get_sandbox_manager', return_value=fake_manager):
            gen = stream_byos_cli(chat_svc, [], 1, [], [])
            with self.assertRaises(RuntimeError):
                for _ in gen:
                    pass

        self.assertFalse(
            ConversationProviderSession.objects.filter(conversation=self.conv, provider='anthropic_sub').exists()
        )

    def test_parent_chain_walking_avoids_n_plus_one_queries(self):
        parent = None
        for i in range(15):
            parent = Message.objects.create(
                conversation=self.conv,
                role='user' if i % 2 == 0 else 'assistant',
                content=f'Turn {i}',
                parent=parent,
            )

        from chat.services.byos_runner import _walk_message_chain
        from chat.services.context_usage import _active_message_chain

        # 15 messages must take constant queries (1 for _walk_message_chain, 2 for _active_message_chain with prefetch)
        with self.assertNumQueries(1):
            walked = _walk_message_chain(parent)
        self.assertEqual(len(walked), 15)

        with self.assertNumQueries(2):
            active = _active_message_chain(self.conv)
        self.assertEqual(len(active), 15)
