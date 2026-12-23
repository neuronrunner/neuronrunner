import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from sandbox.services.git_service import MAX_DIFF_BYTES, SAFE_GIT_CONFIG_ARGS, SandboxGitService


class _FakeContainerRuntime:
    """Executes commands mapped from /workspace to a temporary local directory for unit tests."""

    def __init__(self, workspace_root: Path):
        self.workspace_root = workspace_root
        self.commands: list[tuple[str, ...]] = []

    def exec(self, *cmd, **kwargs):
        self.commands.append(tuple(str(c) for c in cmd))
        mapped = [
            str(self.workspace_root / arg[len("/workspace/"):]) if isinstance(arg, str) and arg.startswith("/workspace/") else arg
            for arg in cmd
        ]
        return subprocess.Popen(mapped, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


class GitDiffBoundsTests(SimpleTestCase):
    def test_run_limited_truncates_large_output(self):
        with TemporaryDirectory() as tmp:
            output, truncated = SandboxGitService._run_limited(
                ["python3", "-c", "print('x' * 100000)"], Path(tmp), 1000,
            )
        self.assertTrue(truncated)
        self.assertLessEqual(len(output), 1000)

    def test_write_git_excludes_adds_heavy_directories(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".git" / "info").mkdir(parents=True)
            SandboxGitService._write_git_excludes(root)
            text = (root / ".git" / "info" / "exclude").read_text(encoding="utf-8")
        self.assertIn("node_modules/", text)
        self.assertIn(".venv/", text)

    def test_get_diff_skips_raw_diff_for_oversized_changes(self):
        with TemporaryDirectory() as tmp:
            with override_settings(LOCAL_WORKSPACE_ROOT=tmp):
                project = SimpleNamespace(
                    workspace=SimpleNamespace(storage_key="test-workspace"),
                    filesystem_path="/workspace/project",
                    slug="project",
                    uuid="project-uuid",
                )
                ws_dir = SandboxGitService.get_workspace_dir(project)
                ws_dir.mkdir(parents=True)
                subprocess.run(["git", "init"], cwd=ws_dir, check=True, capture_output=True)
                subprocess.run(["git", "config", "user.name", "Test"], cwd=ws_dir, check=True)
                subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=ws_dir, check=True)
                (ws_dir / "base.txt").write_text("base\n", encoding="utf-8")
                subprocess.run(["git", "add", "-A"], cwd=ws_dir, check=True)
                subprocess.run(["git", "commit", "-m", "base"], cwd=ws_dir, check=True, capture_output=True)

                (ws_dir / "huge.txt").write_text("x\n" * 60_000, encoding="utf-8")
                fake_runtime = _FakeContainerRuntime(ws_dir.parent)
                with patch.object(SandboxGitService, "_get_runtime", return_value=fake_runtime):
                    result = SandboxGitService.get_diff(project)

        self.assertTrue(result["has_changes"])
        self.assertTrue(result["truncated"])
        self.assertEqual(result["raw_diff"], "")
        self.assertLessEqual(len(result["files"]), 1)
        git_cmds = [cmd for cmd in fake_runtime.commands if "git" in cmd]
        self.assertTrue(git_cmds)
        for cmd in git_cmds:
            for flag in SAFE_GIT_CONFIG_ARGS:
                self.assertIn(flag, cmd)

    def test_get_diff_returns_per_file_unified_diff(self):
        with TemporaryDirectory() as tmp:
            with override_settings(LOCAL_WORKSPACE_ROOT=tmp):
                project = SimpleNamespace(
                    workspace=SimpleNamespace(storage_key="test-workspace"),
                    filesystem_path="/workspace/project",
                    slug="project",
                    uuid="project-uuid",
                )
                ws_dir = SandboxGitService.get_workspace_dir(project)
                ws_dir.mkdir(parents=True)
                subprocess.run(["git", "init"], cwd=ws_dir, check=True, capture_output=True)
                subprocess.run(["git", "config", "user.name", "Test"], cwd=ws_dir, check=True)
                subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=ws_dir, check=True)
                (ws_dir / "hello.txt").write_text("old line\n", encoding="utf-8")
                subprocess.run(["git", "add", "-A"], cwd=ws_dir, check=True)
                subprocess.run(["git", "commit", "-m", "base"], cwd=ws_dir, check=True, capture_output=True)

                (ws_dir / "hello.txt").write_text("new line\n", encoding="utf-8")
                fake_runtime = _FakeContainerRuntime(ws_dir.parent)
                with patch.object(SandboxGitService, "_get_runtime", return_value=fake_runtime):
                    result = SandboxGitService.get_diff(project)

        self.assertTrue(result["has_changes"])
        self.assertFalse(result["truncated"])
        self.assertIn("-old line", result["raw_diff"])
        self.assertIn("+new line", result["raw_diff"])
        self.assertEqual(len(result["files"]), 1)
        self.assertIn("+new line", result["files"][0]["diff"])

    def test_validate_git_ref_rejects_option_injection_and_traversal(self):
        for bad in ("--output=/tmp/pwn", "-n", "HEAD..main", "main\n--flag", "abc\x00def", ""):
            with self.assertRaises(ValueError):
                SandboxGitService.validate_git_ref(bad)
        self.assertEqual(SandboxGitService.validate_git_ref("HEAD~1"), "HEAD~1")
        self.assertEqual(SandboxGitService.validate_git_ref("abc123def456"), "abc123def456")

    def test_subtract_baseline_diff_ignores_unchanged_dirty_submodule(self):
        with TemporaryDirectory() as tmp:
            with override_settings(LOCAL_WORKSPACE_ROOT=tmp):
                project = SimpleNamespace(
                    workspace=SimpleNamespace(storage_key="test-workspace"),
                    filesystem_path="/workspace/project",
                    slug="project",
                    uuid="project-uuid",
                )
                ws_dir = SandboxGitService.get_workspace_dir(project)
                ws_dir.mkdir(parents=True)
                sub_src = Path(tmp) / "sub_origin"
                sub_src.mkdir()
                subprocess.run(["git", "init"], cwd=sub_src, check=True, capture_output=True)
                subprocess.run(["git", "config", "user.name", "Test"], cwd=sub_src, check=True)
                subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=sub_src, check=True)
                (sub_src / "sub.txt").write_text("v1\n", encoding="utf-8")
                subprocess.run(["git", "add", "-A"], cwd=sub_src, check=True)
                subprocess.run(["git", "commit", "-m", "init sub"], cwd=sub_src, check=True, capture_output=True)

                subprocess.run(["git", "init"], cwd=ws_dir, check=True, capture_output=True)
                subprocess.run(["git", "config", "user.name", "Test"], cwd=ws_dir, check=True)
                subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=ws_dir, check=True)
                subprocess.run(
                    ["git", "-c", "protocol.file.allow=always", "submodule", "add", str(sub_src), "core"],
                    cwd=ws_dir,
                    check=True,
                    capture_output=True,
                )
                (ws_dir / "app.py").write_text("print('v1')\n", encoding="utf-8")
                subprocess.run(["git", "add", "-A"], cwd=ws_dir, check=True)
                subprocess.run(["git", "commit", "-m", "base"], cwd=ws_dir, check=True, capture_output=True)

                # Dirty the submodule before the turn starts
                (ws_dir / "core" / "sub.txt").write_text("dirty before turn\n", encoding="utf-8")

                fake_runtime = _FakeContainerRuntime(ws_dir.parent)
                with patch.object(SandboxGitService, "_get_runtime", return_value=fake_runtime):
                    SandboxGitService.create_checkpoint(project, label="Turn before msg")
                    before_diff = SandboxGitService.get_diff(project)
                    # Turn makes no file changes at all
                    after_noop = SandboxGitService.get_diff(project)
                    turn_noop = SandboxGitService.subtract_baseline_diff(after_noop, before_diff)

                    # Turn modifies app.py while submodule remains unchanged-dirty
                    (ws_dir / "app.py").write_text("print('v2')\n", encoding="utf-8")
                    after_edit = SandboxGitService.get_diff(project)
                    turn_edit = SandboxGitService.subtract_baseline_diff(after_edit, before_diff)

        self.assertTrue(before_diff["has_changes"])
        self.assertEqual([f["path"] for f in before_diff["files"]], ["core"])

        self.assertFalse(turn_noop["has_changes"])
        self.assertEqual(turn_noop["files"], [])
        self.assertEqual(turn_noop["raw_diff"], "")

        self.assertTrue(turn_edit["has_changes"])
        self.assertEqual([f["path"] for f in turn_edit["files"]], ["app.py"])
        self.assertEqual(turn_edit["total_additions"], 1)
        self.assertEqual(turn_edit["total_deletions"], 1)
        self.assertIn("+print('v2')", turn_edit["raw_diff"])
        self.assertNotIn("Subproject commit", turn_edit["raw_diff"])

    def test_subtract_baseline_diff_handles_preexisting_modified_file(self):
        before_diff = {
            "has_changes": True,
            "files": [
                {"path": "a.py", "status": "modified", "additions": 1, "deletions": 0, "diff": "+old"},
                {"path": "b.py", "status": "modified", "additions": 2, "deletions": 1, "diff": "+same"},
            ],
            "total_additions": 3,
            "total_deletions": 1,
            "raw_diff": "+old\n+same",
            "truncated": False,
            "head_commit": "abc123",
        }
        after_diff = {
            "has_changes": True,
            "files": [
                {"path": "a.py", "status": "modified", "additions": 2, "deletions": 0, "diff": "+old\n+new"},
                {"path": "b.py", "status": "modified", "additions": 2, "deletions": 1, "diff": "+same"},
            ],
            "total_additions": 4,
            "total_deletions": 1,
            "raw_diff": "+old\n+new\n+same",
            "truncated": False,
            "head_commit": "abc123",
        }

        result = SandboxGitService.subtract_baseline_diff(after_diff, before_diff)
        self.assertTrue(result["has_changes"])
        self.assertEqual([f["path"] for f in result["files"]], ["a.py"])
        self.assertEqual(result["total_additions"], 2)
        self.assertEqual(result["total_deletions"], 0)
        self.assertEqual(result["raw_diff"], "+old\n+new")
