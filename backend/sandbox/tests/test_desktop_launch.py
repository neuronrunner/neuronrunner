"""Desktop `launch`: Chrome-family names resolve to the installed browser instead of failing on the first try."""
from unittest.mock import Mock, patch

from django.test import SimpleTestCase

from sandbox.services import file_tools


def _which(installed):
    def which(name, path=None):
        return installed.get(name)

    return which


class DesktopLaunchTests(SimpleTestCase):
    def launch(self, command, installed, *, popen=None, **kwargs):
        popen = popen or Mock(return_value=Mock(pid=4242))
        with patch.object(file_tools, "_ensure_desktop_ready", return_value={"PATH": "/usr/bin"}), \
             patch.object(file_tools, "_capture_desktop_screenshot", return_value={"path": "/tmp/shot.png"}) as shot, \
             patch("shutil.which", side_effect=_which(installed)), \
             patch("time.sleep"), \
             patch.object(file_tools.subprocess, "Popen", popen):
            result = file_tools.desktop_control("launch", command=command, **kwargs)
        return result, popen, shot

    def test_google_chrome_falls_back_to_the_installed_chromium(self):
        result, popen, _ = self.launch("google-chrome https://example.com", {"chromium": "/usr/bin/chromium"})
        self.assertEqual(result["status"], "ok")
        argv = popen.call_args.args[0]
        self.assertEqual(argv[0], "/usr/bin/chromium")
        self.assertIn("--no-sandbox", argv)
        self.assertEqual(argv[-1], "https://example.com")
        self.assertIn("google-chrome", result["note"])
        self.assertIn("chromium", result["note"])
        self.assertIn(result["note"], result["message"])

    def test_an_installed_browser_is_used_as_asked_without_a_note(self):
        result, popen, _ = self.launch("google-chrome", {"google-chrome": "/opt/google/chrome/google-chrome", "chromium": "/usr/bin/chromium"})
        argv = popen.call_args.args[0]
        self.assertEqual(argv[0], "/opt/google/chrome/google-chrome")
        self.assertIn("--no-first-run", argv)
        self.assertIn("--no-default-browser-check", argv)
        self.assertNotIn("note", result)

    def test_chrome_alias_prefers_google_chrome_over_chromium(self):
        result, popen, _ = self.launch(
            "chrome https://example.com",
            {"google-chrome-stable": "/usr/bin/google-chrome-stable", "chromium": "/usr/bin/chromium"},
        )
        self.assertEqual(result["status"], "ok")
        argv = popen.call_args.args[0]
        self.assertEqual(argv[0], "/usr/bin/google-chrome-stable")
        self.assertEqual(argv[-1], "https://example.com")

    def test_chromium_flags_are_not_duplicated(self):
        _, popen, _ = self.launch(["chromium", "--no-sandbox", "about:blank"], {"chromium": "/usr/bin/chromium"})
        self.assertEqual(popen.call_args.args[0].count("--no-sandbox"), 1)

    def test_other_programs_are_launched_untouched(self):
        result, popen, _ = self.launch("xfce4-terminal --maximize", {"xfce4-terminal": "/usr/bin/xfce4-terminal"})
        self.assertEqual(popen.call_args.args[0], ["/usr/bin/xfce4-terminal", "--maximize"])
        self.assertNotIn("note", result)

    def test_missing_program_returns_a_clear_error_without_spawning(self):
        result, popen, shot = self.launch("not-a-real-app", {"chromium": "/usr/bin/chromium"})
        self.assertIn("not installed", result["error"])
        self.assertIn("not-a-real-app", result["error"])
        popen.assert_not_called()
        shot.assert_not_called()

    def test_browser_request_with_no_browser_installed_is_an_error(self):
        result, popen, _ = self.launch("google-chrome", {})
        self.assertIn("not installed", result["error"])
        popen.assert_not_called()

    def test_spawn_failures_are_reported_not_raised(self):
        boom = Mock(side_effect=OSError(13, "Permission denied"))
        result, _, shot = self.launch("chromium", {"chromium": "/usr/bin/chromium"}, popen=boom)
        self.assertIn("Permission denied", result["error"])
        shot.assert_not_called()

    def test_screenshot_can_be_skipped(self):
        result, _, shot = self.launch("chromium", {"chromium": "/usr/bin/chromium"}, include_screenshot=False)
        self.assertEqual(result["status"], "ok")
        shot.assert_not_called()
