import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/draft-release.py"
SPEC = importlib.util.spec_from_file_location("draft_release", SCRIPT)
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)

REPO = "owner/pixel-hq"
TAG = "v1.8.8"
ENDPOINT = f"repos/{REPO}/releases"
ORIGINAL = f"""## What's Changed
* feat: snap desks by @alice in https://github.com/{REPO}/pull/42
* fix: align saved desks by @bob in https://github.com/{REPO}/pull/43

**Full Changelog**: https://github.com/{REPO}/compare/v1.8.7...{TAG}
"""
SECTIONS = [{
    "heading": "Desks stay lined up",
    "detail": "Drag a desk to the nearest free spot on the grid.",
    "pull_requests": [42, 43],
}]
PRS = [
    {"title": "feat: snap desks", "body": "Desks snap after a drag.", "user": {"login": "alice"}},
    {"title": "fix: align saved desks", "body": None, "user": {"login": "bob"}},
]


class ReleaseTests(unittest.TestCase):
    def test_grouped_notes_keep_original_contributor_links(self):
        with patch.object(release, "github", side_effect=PRS), patch.object(release, "summarize", return_value=SECTIONS):
            body = release.release_notes(ORIGINAL, REPO, "test-key")
        self.assertIn("### Desks stay lined up", body)
        self.assertIn(f"@alice ([#42](https://github.com/{REPO}/pull/42))", body)
        self.assertIn(f"@bob ([#43](https://github.com/{REPO}/pull/43))", body)
        self.assertIn("Full changelog", body)
        self.assertNotIn("feat:", body)

    def test_missing_key_quota_error_and_bad_references_use_original(self):
        with patch.object(release, "github") as github:
            self.assertEqual(release.release_notes(ORIGINAL, REPO, None), ORIGINAL)
            github.assert_not_called()
        for result in [HTTPError("", 429, "quota", {}, None), [{**SECTIONS[0], "pull_requests": [42, 99]}],
                       [{**SECTIONS[0], "pull_requests": [42]}]]:
            response = Mock(side_effect=result) if isinstance(result, Exception) else Mock(return_value=result)
            with patch.object(release, "github", side_effect=PRS), patch.object(release, "summarize", response):
                self.assertEqual(release.release_notes(ORIGINAL, REPO, "test-key"), ORIGINAL)

    def test_gemini_request_pins_requested_model(self):
        response = Mock()
        response.read.return_value = json.dumps({"candidates": [{
            "finishReason": "STOP",
            "content": {"parts": [{"text": "internal thought", "thought": True}, {"text": json.dumps({"sections": SECTIONS})}]},
        }]}).encode()
        with patch.object(release, "urlopen") as send:
            send.return_value.__enter__.return_value = response
            self.assertEqual(release.summarize("test-key", ORIGINAL, []), SECTIONS)
            request = send.call_args.args[0]
            self.assertTrue(request.full_url.endswith("/gemini-3.5-flash-lite:generateContent"))
            self.assertEqual(request.get_header("X-goog-api-key"), "test-key")
            self.assertNotIn(b"test-key", request.data)

    def test_tag_bumping_and_resolving(self):
        self.assertEqual(release.bump_tag("v1.8.10", "patch"), "v1.8.11")
        self.assertEqual(release.bump_tag("v1.8.10", "minor"), "v1.9.0")
        self.assertEqual(release.bump_tag("v1.8.10", "major"), "v2.0.0")
        with self.assertRaises(ValueError):
            release.bump_tag("invalid", "patch")

        # resolve_tag with explicit tag
        self.assertEqual(release.resolve_tag(REPO, "v2.0.0", "patch"), "v2.0.0")
        with self.assertRaises(ValueError):
            release.resolve_tag(REPO, "2.0.0", "patch")

        # resolve_tag auto-bump from latest
        mock_tags = [{"name": "v1.0.0"}, {"name": "v1.8.10"}, {"name": "v1.8.2"}, {"name": "other-tag"}]
        with patch.object(release, "github", return_value=mock_tags):
            self.assertEqual(release.resolve_tag(REPO, "", "patch"), "v1.8.11")
            self.assertEqual(release.resolve_tag(REPO, "", "minor"), "v1.9.0")
            self.assertEqual(release.resolve_tag(REPO, "", "major"), "v2.0.0")

        # API failure or missing semver tags raises ValueError (never auto-bump to v0.0.1)
        with patch.object(release, "github", return_value=[]):
            with self.assertRaises(ValueError):
                release.resolve_tag(REPO, "", "patch")

    def test_get_latest_tag_validation(self):
        # Invalid response type
        with patch.object(release, "github", return_value={"message": "Not Found"}):
            with self.assertRaises(ValueError):
                release.get_latest_tag(REPO)

        # Only non-semver tags
        with patch.object(release, "github", return_value=[{"name": "beta-1"}, {"name": "latest"}]):
            with self.assertRaises(ValueError):
                release.get_latest_tag(REPO)

        # Sort order check (e.g. 1.8.10 > 1.8.2)
        tags = [{"name": "v1.8.2"}, {"name": "v1.8.10"}, {"name": "v1.8.9"}]
        with patch.object(release, "github", return_value=tags):
            self.assertEqual(release.get_latest_tag(REPO), "v1.8.10")

    def test_get_latest_tag_multi_page_pagination(self):
        # Page 1 has 100 tags (v1.0.0 .. v1.0.99)
        page1 = [{"name": f"v1.0.{i}"} for i in range(100)]
        # Page 2 has 5 tags, including higher version v1.8.10
        page2 = [{"name": "v1.8.10"}, {"name": "v1.8.2"}]
        with patch.object(release, "github", side_effect=[page1, page2]):
            latest = release.get_latest_tag(REPO)
            self.assertEqual(latest, "v1.8.10")

    def test_resolve_target_commit_validates_ancestor_of_main(self):
        # Commit outside main should raise ValueError
        with patch("subprocess.run") as mock_run:
            mock_run.return_value = Mock(returncode=1)
            with self.assertRaises(ValueError):
                release.resolve_target_commit("bad_commit_sha")

        # Commit on main should succeed
        with patch("subprocess.run") as mock_run:
            mock_run.return_value = Mock(returncode=0)
            self.assertEqual(release.resolve_target_commit("good_commit_sha"), "good_commit_sha")

    def test_get_release_edit_url_handles_untagged_and_fallback(self):
        # Untagged draft release URL from GitHub API
        untagged_res = {"html_url": f"https://github.com/{REPO}/releases/tag/untagged-abcdef123456"}
        self.assertEqual(
            release.get_release_edit_url(REPO, TAG, untagged_res),
            f"https://github.com/{REPO}/releases/edit/untagged-abcdef123456"
        )

        # Tagged release URL
        tagged_res = {"html_url": f"https://github.com/{REPO}/releases/tag/{TAG}"}
        self.assertEqual(
            release.get_release_edit_url(REPO, TAG, tagged_res),
            f"https://github.com/{REPO}/releases/edit/{TAG}"
        )

        # Fallback when html_url is empty
        self.assertEqual(
            release.get_release_edit_url(REPO, TAG, {}),
            f"https://github.com/{REPO}/releases/edit/{TAG}"
        )

    def test_generate_changelog_strategies(self):
        # manual strategy
        self.assertEqual(release.generate_changelog(REPO, TAG, "manual", "Handwritten notes", None), "Handwritten notes")

        # github strategy and custom header
        generated = {"body": ORIGINAL}
        with patch.object(release, "github", return_value=generated) as api:
            self.assertEqual(release.generate_changelog(REPO, TAG, "github", None, None, target_commit="sha123"), ORIGINAL)
            api.assert_called_with(f"{ENDPOINT}/generate-notes", {"tag_name": TAG, "target_commitish": "sha123"})
            with_header = release.generate_changelog(REPO, TAG, "github", "Notice Header", None, target_commit="sha123")
            self.assertTrue(with_header.startswith("Notice Header\n\n## What's Changed"))

        # gemini strategy with custom header
        meta = {"private": False}
        with patch.object(release, "github", side_effect=[generated, meta, PRS[0], PRS[1]]), \
             patch.object(release, "summarize", return_value=SECTIONS):
            notes = release.generate_changelog(REPO, TAG, "gemini", "Gemini Header", "test-key", target_commit="sha123")
            self.assertTrue(notes.startswith("Gemini Header\n\n### Desks stay lined up"))

    def test_check_tag_ancestor_of_main(self):
        # Reject tag pointing to commit outside main
        with patch("subprocess.run") as mock_run:
            mock_run.side_effect = [
                Mock(returncode=0, stdout="deadbeef\n"),  # git rev-parse (tag exists)
                Mock(returncode=1),                       # merge-base with main (fails)
                Mock(returncode=1),                       # merge-base with origin/main (fails)
                Mock(returncode=1),                       # merge-base with FETCH_HEAD (fails)
                Mock(returncode=1),                       # merge-base with HEAD (fails)
            ]
            with self.assertRaises(ValueError):
                release.check_tag_ancestor_of_main("v1.8.10")

        # Accept tag that is ancestor of main
        with patch("subprocess.run") as mock_run:
            mock_run.side_effect = [
                Mock(returncode=0, stdout="deadbeef\n"),
                Mock(returncode=0),                       # merge-base with main succeeds
            ]
            release.check_tag_ancestor_of_main("v1.8.10")

        # Tag does not exist yet (rev-parse non-zero) - should pass
        with patch("subprocess.run") as mock_run:
            mock_run.return_value = Mock(returncode=1)
            release.check_tag_ancestor_of_main("v1.8.11")

    def test_create_release_success_and_sha_synchronization(self):
        meta = {"private": False}
        generated = {"body": ORIGINAL}
        mock_sha = "abcdef1234567890abcdef1234567890abcdef12"

        # Verify target_commitish is passed to both generate-notes and create release payload
        with patch.object(release, "resolve_target_commit", return_value=mock_sha), \
             patch.object(release, "check_tag_ancestor_of_main"), \
             patch.object(release, "github", side_effect=[[{"name": "v1.8.9"}], [], generated, meta, PRS[0], PRS[1], {"html_url": "https://github.com/rel/99"}]) as api, \
             patch.object(release, "summarize", return_value=SECTIONS):
            result = release.create_release(
                repo=REPO, tag_input="", bump_type="patch", strategy="gemini",
                custom_notes="", urgent=True, draft=False, api_key="test-key",
                target_commitish=mock_sha
            )
            self.assertEqual(result["html_url"], "https://github.com/rel/99")
            # Call to generate-notes
            gen_notes_call = api.call_args_list[2]
            self.assertEqual(gen_notes_call.args[1]["target_commitish"], mock_sha)
            # Call to create release
            create_payload = api.call_args.args[1]
            self.assertEqual(create_payload["target_commitish"], mock_sha)
            self.assertEqual(create_payload["tag_name"], "v1.8.10")
            self.assertFalse(create_payload["draft"])
            self.assertTrue(create_payload["body"].startswith("[urgent]\n\n### Desks stay lined up"))

        # Success creation with draft=True and manual notes
        with patch.object(release, "resolve_target_commit", return_value=mock_sha), \
             patch.object(release, "check_tag_ancestor_of_main"), \
             patch.object(release, "github", side_effect=[[], {"html_url": "https://github.com/rel/100"}]) as api:
            result = release.create_release(
                repo=REPO, tag_input="v1.8.10", bump_type="patch", strategy="manual",
                custom_notes="My manual notes", urgent=False, draft=True, api_key=None,
                target_commitish=mock_sha
            )
            self.assertEqual(result["html_url"], "https://github.com/rel/100")
            payload = api.call_args.args[1]
            self.assertTrue(payload["draft"])
            self.assertEqual(payload["target_commitish"], mock_sha)
            self.assertEqual(payload["body"], "My manual notes")

    def test_create_release_writes_step_summary_with_untagged_link(self):
        with tempfile.NamedTemporaryFile("w+", delete=False) as tmp_summary:
            summary_path = tmp_summary.name

        untagged_url = f"https://github.com/{REPO}/releases/tag/untagged-37c8c65239e2"
        expected_edit_url = f"https://github.com/{REPO}/releases/edit/untagged-37c8c65239e2"

        try:
            with patch.dict("os.environ", {"GITHUB_STEP_SUMMARY": summary_path}), \
                 patch.object(release, "resolve_target_commit", return_value="1234567890abcdef"), \
                 patch.object(release, "check_tag_ancestor_of_main"), \
                 patch.object(release, "github", side_effect=[[], {"html_url": untagged_url}]):
                release.create_release(
                    repo=REPO, tag_input="v1.8.12", bump_type="patch", strategy="manual",
                    custom_notes="Notes", urgent=False, draft=True, api_key=None,
                    target_commitish="1234567890abcdef"
                )
            with open(summary_path, "r", encoding="utf-8") as f:
                content = f.read()
            self.assertIn("### 🚀 Pixel HQ Release `v1.8.12` (Draft)", content)
            self.assertIn(f"👉 **[Click here to review, edit notes, and publish release]({expected_edit_url})**", content)
        finally:
            Path(summary_path).unlink(missing_ok=True)

    def test_create_release_fails_if_release_already_exists(self):
        with patch.object(release, "github", return_value=[{"tag_name": "v1.8.10"}]):
            with self.assertRaises(ValueError):
                release.create_release(
                    repo=REPO, tag_input="v1.8.10", bump_type="patch", strategy="manual",
                    custom_notes="", urgent=False, draft=False, api_key=None
                )

    def test_cli_dispatch(self):
        with patch.object(release, "create_release") as mock_create, \
             patch.dict("os.environ", {
                 "GITHUB_REPOSITORY": REPO,
                 "RELEASE_TAG_INPUT": "v1.8.11",
                 "BUMP_TYPE": "patch",
                 "CHANGELOG_SOURCE": "manual",
                 "CUSTOM_NOTES": "My notes",
                 "IS_URGENT": "true",
                 "IS_DRAFT": "true",
                 "GEMINI_API_KEY": "k",
                 "TARGET_COMMITISH": "sha123",
             }):
            release.create_release(
                repo=release.os.environ["GITHUB_REPOSITORY"],
                tag_input=release.os.environ.get("RELEASE_TAG_INPUT", ""),
                bump_type=release.os.environ.get("BUMP_TYPE", "patch"),
                strategy=release.os.environ.get("CHANGELOG_SOURCE", "gemini"),
                custom_notes=release.os.environ.get("CUSTOM_NOTES", ""),
                urgent=release.os.environ.get("IS_URGENT", "").lower() in ("true", "1", "yes"),
                draft=release.os.environ.get("IS_DRAFT", "").lower() in ("true", "1", "yes"),
                api_key=release.os.environ.get("GEMINI_API_KEY"),
                target_commitish=release.os.environ.get("TARGET_COMMITISH"),
            )
            mock_create.assert_called_once_with(
                repo=REPO, tag_input="v1.8.11", bump_type="patch", strategy="manual",
                custom_notes="My notes", urgent=True, draft=True, api_key="k",
                target_commitish="sha123"
            )


if __name__ == "__main__":
    unittest.main()
