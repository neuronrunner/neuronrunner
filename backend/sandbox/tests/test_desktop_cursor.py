"""Unit tests for smooth Bézier desktop mouse motion, cursor event bus, and resize."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from django.test import SimpleTestCase

from sandbox.services import file_tools


class DesktopCursorAndMotionTests(SimpleTestCase):
    def test_bezier_points_end_exactly_at_target_and_curve_smoothly(self):
        pts = file_tools._bezier_points(100, 100, 700, 400, 14)
        self.assertEqual(len(pts), 14)
        self.assertEqual(pts[-1], [700, 400])
        # Midpoint should be between start and end (with subtle arc)
        mid_x, mid_y = pts[len(pts) // 2]
        self.assertTrue(200 < mid_x < 600)
        self.assertTrue(150 < mid_y < 380)

    def test_click_glides_smoothly_and_emits_move_and_click_events(self):
        with TemporaryDirectory() as tmp:
            runtime_dir = Path(tmp)
            events_path = runtime_dir / "cursor-events.jsonl"
            xdotool_calls = []

            def fake_xdotool(_env, *args):
                xdotool_calls.append(args)

            with patch.object(file_tools, "DESKTOP_RUNTIME_DIR", runtime_dir), \
                 patch.object(file_tools, "DESKTOP_CURSOR_EVENTS_PATH", events_path), \
                 patch.object(file_tools, "_ensure_desktop_ready", return_value={"DISPLAY": ":1"}), \
                 patch.object(file_tools, "_desktop_screen_size", return_value=(1600, 900)), \
                 patch.object(file_tools, "_get_mouse_location", return_value=(100, 100)), \
                 patch.object(file_tools, "_run_xdotool", side_effect=fake_xdotool), \
                 patch("time.sleep"):
                res = file_tools.desktop_control("click", x=620, y=380, include_screenshot=False)

            self.assertEqual(res["status"], "ok")
            # First xdotool call should be chained smooth mousemove, second should be click
            self.assertEqual(len(xdotool_calls), 2)
            self.assertGreater(xdotool_calls[0].count("mousemove"), 5)
            self.assertIn("sleep", xdotool_calls[0])
            self.assertEqual(xdotool_calls[1][0], "click")

            events = [json.loads(line) for line in events_path.read_text().splitlines() if line.strip()]
            self.assertEqual([e["type"] for e in events], ["move", "click"])
            self.assertEqual(events[0]["to_x"], 620)
            self.assertEqual(events[0]["to_y"], 380)
            self.assertGreaterEqual(len(events[0]["points"]), 8)
            self.assertEqual(events[1]["x"], 620)
            self.assertEqual(events[1]["y"], 380)
            self.assertEqual(events[1]["screen_w"], 1600)

    def test_animate_false_teleports_without_sleep_steps(self):
        with TemporaryDirectory() as tmp:
            runtime_dir = Path(tmp)
            events_path = runtime_dir / "cursor-events.jsonl"
            xdotool_calls = []

            with patch.object(file_tools, "DESKTOP_RUNTIME_DIR", runtime_dir), \
                 patch.object(file_tools, "DESKTOP_CURSOR_EVENTS_PATH", events_path), \
                 patch.object(file_tools, "_ensure_desktop_ready", return_value={"DISPLAY": ":1"}), \
                 patch.object(file_tools, "_desktop_screen_size", return_value=(1600, 900)), \
                 patch.object(file_tools, "_get_mouse_location", return_value=(100, 100)), \
                 patch.object(file_tools, "_run_xdotool", side_effect=lambda _e, *a: xdotool_calls.append(a)):
                res = file_tools.desktop_control("move_mouse", x=500, y=300, animate=False, include_screenshot=False)

            self.assertEqual(res["status"], "ok")
            self.assertEqual(xdotool_calls, [("mousemove", "500", "300")])
            events = [json.loads(line) for line in events_path.read_text().splitlines() if line.strip()]
            self.assertEqual(events[0]["duration_ms"], 0)

    def test_drag_and_scroll_emit_events_and_stepped_delays(self):
        with TemporaryDirectory() as tmp:
            runtime_dir = Path(tmp)
            events_path = runtime_dir / "cursor-events.jsonl"
            xdotool_calls = []

            with patch.object(file_tools, "DESKTOP_RUNTIME_DIR", runtime_dir), \
                 patch.object(file_tools, "DESKTOP_CURSOR_EVENTS_PATH", events_path), \
                 patch.object(file_tools, "_ensure_desktop_ready", return_value={"DISPLAY": ":1"}), \
                 patch.object(file_tools, "_desktop_screen_size", return_value=(1600, 900)), \
                 patch.object(file_tools, "_get_mouse_location", return_value=(200, 200)), \
                 patch.object(file_tools, "_run_xdotool", side_effect=lambda _e, *a: xdotool_calls.append(a)):
                drag_res = file_tools.desktop_control("drag", x=200, y=200, to_x=500, to_y=450, include_screenshot=False)
                scroll_res = file_tools.desktop_control("scroll", direction="down", amount=6, include_screenshot=False)

            self.assertEqual(drag_res["status"], "ok")
            self.assertEqual(scroll_res["status"], "ok")
            events = [json.loads(line) for line in events_path.read_text().splitlines() if line.strip()]
            types = [e["type"] for e in events]
            self.assertIn("drag_start", types)
            self.assertIn("drag_move", types)
            self.assertIn("drag_end", types)
            self.assertIn("scroll", types)
            scroll_call = xdotool_calls[-1]
            self.assertEqual(scroll_call[:3], ("click", "--repeat", "6"))
            self.assertIn("--delay", scroll_call)

    def test_screenshot_passes_pointer_flag_to_scrot(self):
        with TemporaryDirectory() as tmp:
            shot_path = Path(tmp) / "shot.png"

            def fake_run(cmd, **_kwargs):
                shot_path.write_bytes(b"\x89PNG\r\n\x1a\nfake")
                return Mock(returncode=0, stdout="", stderr="")

            with patch.object(file_tools, "_desktop_screen_size", return_value=(1280, 720)), \
                 patch.object(file_tools, "_normalize_path", return_value=shot_path), \
                 patch.object(file_tools.subprocess, "run", side_effect=fake_run) as run_mock:
                snap = file_tools._capture_desktop_screenshot({"DISPLAY": ":1"}, "shot.png")

            self.assertEqual(snap["width"], 1280)
            self.assertEqual(run_mock.call_args.args[0][:3], ["scrot", "-p", "--overwrite"])

    def test_resize_action_validates_bounds(self):
        with patch.object(file_tools, "_ensure_desktop_ready", return_value={"DISPLAY": ":1"}):
            self.assertIn("error", file_tools.desktop_control("resize"))
            self.assertIn("error", file_tools.desktop_control("resize", width=100, height=100))

    def test_recording_state_lives_in_runtime_dir_not_root_state_dir(self):
        self.assertEqual(file_tools.DESKTOP_RECORDING_PATH.parent, file_tools.DESKTOP_RUNTIME_DIR)

    def test_cursor_event_rotation_writes_only_new_event_without_replaying_old_lines(self):
        with TemporaryDirectory() as tmp:
            runtime_dir = Path(tmp)
            events_path = runtime_dir / "cursor-events.jsonl"
            # Seed oversized file with old events
            old_line = json.dumps({"ts": 1.0, "type": "move", "x": 10, "y": 10}) + "\n"
            events_path.write_text(old_line * 100, encoding="utf-8")

            with patch.object(file_tools, "DESKTOP_RUNTIME_DIR", runtime_dir), \
                 patch.object(file_tools, "DESKTOP_CURSOR_EVENTS_PATH", events_path), \
                 patch.object(file_tools, "DESKTOP_CURSOR_EVENTS_MAX_BYTES", 200):
                file_tools._emit_cursor_event({"type": "click", "x": 420, "y": 310})

            lines = [json.loads(ln) for ln in events_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
            self.assertEqual(len(lines), 1)
            self.assertEqual(lines[0]["type"], "click")
            self.assertEqual(lines[0]["x"], 420)

    def test_cdp_client_reassembles_fragmented_frames_and_echoes_ping_payload(self):
        from mcp import cdp_cursor_bridge

        # Construct: Ping ("hi") + fragmented text ("{\"id\":1," with FIN=0) + continuation ("\"result\":{}}" with FIN=1)
        def make_server_frame(fin: bool, opcode: int, data: bytes) -> bytes:
            b0 = (0x80 if fin else 0x00) | (opcode & 0x0F)
            return bytes([b0, len(data)]) + data

        stream = (
            make_server_frame(True, 0x09, b"hi")
            + make_server_frame(False, 0x01, b'{"id":1,')
            + make_server_frame(True, 0x00, b'"result":{"ok":true}}')
        )

        sent = bytearray()

        class FakeSocket:
            def __init__(self, data: bytes):
                self._data = bytearray(data)

            def recv(self, n: int) -> bytes:
                chunk = bytes(self._data[:n])
                del self._data[:n]
                return chunk

            def sendall(self, data: bytes) -> None:
                sent.extend(data)

        client = object.__new__(cdp_cursor_bridge._MinimalCDPClient)
        client._sock = FakeSocket(stream)
        client._buf = bytearray()

        msg = client._recv_message()
        self.assertEqual(json.loads(msg), {"id": 1, "result": {"ok": True}})
        # Verify masked Pong frame echoed "hi"
        self.assertEqual(sent[0], 0x8A)
        self.assertEqual(sent[1], 0x80 | 2)
        mask = sent[2:6]
        unmasked = bytes(b ^ mask[i & 3] for i, b in enumerate(sent[6:8]))
        self.assertEqual(unmasked, b"hi")
