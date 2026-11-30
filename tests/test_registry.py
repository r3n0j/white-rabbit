"""Registre de session : stockage, MR, notes, ToDo, purge, rafraîchissement.

Contrôle de contrat glab réel (optionnel) :
  SESSION_REGISTRY_CONTRACT_MR=<url d'une MR existante> python3 -m unittest tests.test_registry
"""
import json
import os
import re
import threading
import time
import unittest
from unittest import mock

from tests.helpers import IsolatedCase
from white_rabbit import adapters
from white_rabbit import registry as reg

SID = "11111111-2222-3333-4444-555555555555"
MR1 = "https://gitlab.com/arx-cf/atlas-api/-/merge_requests/189"
MR2 = "https://gitlab.com/arx-cf/ops/-/merge_requests/77"
SPAWN_REFRESH = reg.spawn_refresh


def NOTES(vault):
    return {"enabled": True, "root": vault, "link": "obsidian", "vault": "Omniscience"}


class RegistryCase(IsolatedCase):
    def setUp(self):
        super().setUp()
        self.vault = os.path.join(self.root, "Omniscience")
        os.makedirs(os.path.join(self.vault, "B. Areas", "Claude Code"))
        self.configure(notes=NOTES(self.vault))
        self.addCleanup(os.environ.pop, "STUB_GLAB_RESPONSES", None)
        spawn = mock.patch.object(reg, "spawn_refresh")
        spawn.start()
        self.addCleanup(spawn.stop)

    def note(self, *parts):
        path = os.path.join(self.vault, *parts)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            fh.write("x")
        return path


class LibraryTest(RegistryCase):
    def test_unknown_session_is_empty(self):
        data = reg.load(SID)
        self.assertEqual(data["mrs"], [])
        self.assertEqual(data["notes"], [])

    def test_add_mr_parses_project_and_dedups(self):
        self.assertTrue(reg.add_mr(SID, MR1, "/repo"))
        self.assertFalse(reg.add_mr(SID, MR1, "/repo"))
        mrs = reg.load(SID)["mrs"]
        self.assertEqual(len(mrs), 1)
        self.assertEqual(mrs[0]["project"], "arx-cf/atlas-api")
        self.assertEqual(mrs[0]["iid"], 189)
        self.assertEqual(mrs[0]["state"], "opened")
        self.assertIsNone(mrs[0]["checked_at"])

    def test_add_note_only_inside_vault(self):
        inside = self.note("B. Areas", "Claude Code", "x.md")
        outside = os.path.join(self.root, "y.md")
        self.assertTrue(reg.add_note(SID, inside, True))
        self.assertFalse(reg.add_note(SID, outside, True))
        self.assertFalse(reg.add_note(SID, self.note("B. Areas", "a.txt"), True))
        self.assertEqual([n["title"] for n in reg.load(SID)["notes"]], ["x"])

    def test_created_note_stays_created(self):
        path = self.note("B. Areas", "Claude Code", "x.md")
        reg.add_note(SID, path, True)
        reg.add_note(SID, path, False)
        notes = reg.load(SID)["notes"]
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0]["action"], "created")

    def test_vault_name_comes_from_the_settings(self):
        self.configure(notes={"enabled": True, "root": self.vault, "link": "obsidian", "vault": "TeamVault"})
        self.assertTrue(reg.note_link(self.note("x.md")).startswith("obsidian://open?vault=TeamVault&"))

    def test_obsidian_uri_encodes_spaces_and_accents(self):
        path = self.note("B. Areas", "Claude Code", "Décision réseau.md")
        self.assertEqual(
            reg.note_link(path),
            "obsidian://open?vault=Omniscience&file="
            "B.%20Areas%2FClaude%20Code%2FD%C3%A9cision%20r%C3%A9seau",
        )

    def test_merged_and_closed_mrs_are_hidden(self):
        reg.add_mr(SID, MR1)
        reg.add_mr(SID, MR2)
        data = reg.load(SID)
        data["mrs"][0]["state"] = "merged"
        self.assertEqual([mr["iid"] for mr in reg.visible_mrs(data)], [77])
        data["mrs"][1]["state"] = "closed"
        self.assertEqual(reg.visible_mrs(data), [])

    def test_mr_counts_split_merged_and_to_merge(self):
        data = {"mrs": [{"state": "merged"}, {"state": "opened"}, {"state": "opened"}, {"state": "closed"}]}
        self.assertEqual(reg.mr_counts(data), (1, 2))
        self.assertEqual(reg.mr_counts({"mrs": []}), (0, 0))

    def test_fresh_merged_are_the_mrs_merged_since_the_last_mark(self):
        reg.add_mr(SID, MR1)
        reg.add_mr(SID, MR2)
        data = reg.load(SID)
        data["mrs"][0]["state"] = "merged"
        self.assertEqual([mr["iid"] for mr in reg.fresh_merged(data)], [189])
        reg._write(data)
        self.assertTrue(reg.mark_merged_seen(SID))
        data = reg.load(SID)
        self.assertEqual(reg.fresh_merged(data), [])
        data["mrs"][1]["state"] = "merged"
        self.assertEqual([mr["iid"] for mr in reg.fresh_merged(data)], [77])

    def test_mark_merged_seen_changes_nothing_twice(self):
        reg.add_mr(SID, MR1)
        self.assertFalse(reg.mark_merged_seen(SID))
        data = reg.load(SID)
        data["mrs"][0]["state"] = "merged"
        reg._write(data)
        self.assertTrue(reg.mark_merged_seen(SID))
        self.assertFalse(reg.mark_merged_seen(SID))
        self.assertFalse(reg.mark_merged_seen("inconnue"))

    def test_corrupted_file_is_treated_as_empty(self):
        os.makedirs(self.dir)
        with open(os.path.join(self.dir, f"{SID}.json"), "w") as fh:
            fh.write('{"mrs": [')
        self.assertEqual(reg.load(SID)["mrs"], [])
        self.assertTrue(reg.add_mr(SID, MR1))
        self.assertEqual(len(reg.load(SID)["mrs"]), 1)

    def test_concurrent_captures_lose_nothing(self):
        urls = [f"https://gitlab.com/arx-cf/r{i}/-/merge_requests/{i}" for i in range(20)]
        threads = [threading.Thread(target=reg.add_mr, args=(SID, u)) for u in urls]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(reg.load(SID)["mrs"]), 20)

    def test_unsafe_session_id_writes_nothing(self):
        self.assertFalse(reg.add_mr("../evil", MR1))
        self.assertFalse(reg.add_mr(None, MR1))
        self.assertFalse(os.path.exists(os.path.join(self.root, "evil.json")))

    def test_todo_items_flags_the_marked_item(self):
        self.assertEqual(reg.todo_items(["Relire !5", "[next] Valider le plan 2"]), [
            {"text": "Relire !5", "next": False}, {"text": "Valider le plan 2", "next": True}])

    def test_todo_items_defaults_next_to_first_and_keeps_first_marked(self):
        self.assertEqual([t["next"] for t in reg.todo_items(["A", "B"])], [True, False])
        self.assertEqual([t["next"] for t in reg.todo_items(["A", "[NEXT] B", "[next] C"])],
                         [False, True, False])

    def test_todo_items_normalize_labels_and_skip_empty_ones(self):
        self.assertEqual(reg.todo_items(["- Nouveau   item", "  ", "[next]"]),
                         [{"text": "Nouveau item", "next": True}])
        self.assertEqual(reg.todo_items([]), [])

    def test_todo_items_cap_count_and_length(self):
        self.assertEqual(len(reg.todo_items(["item %d" % i for i in range(15)])), reg.TODO_MAX_ITEMS)
        long = reg.todo_items(["x" * 300])[0]["text"]
        self.assertEqual(len(long), reg.TODO_MAX_CHARS)
        self.assertTrue(long.endswith("…"))

    def test_todo_items_keep_a_next_beyond_the_cap(self):
        todos = reg.todo_items(["item %d" % i for i in range(12)] + ["[next] la vraie"])
        self.assertEqual(len(todos), reg.TODO_MAX_ITEMS)
        self.assertEqual(todos[-1], {"text": "la vraie", "next": True})
        self.assertEqual(sum(t["next"] for t in todos), 1)

    def test_todo_items_reject_non_lists_of_strings(self):
        self.assertIsNone(reg.todo_items("A"))
        self.assertIsNone(reg.todo_items(None))
        self.assertIsNone(reg.todo_items(["A", 3]))
        self.assertFalse(reg.set_todo_items(SID, {"x": 1}))

    def test_set_todo_items_replaces_and_keeps_mrs_and_notes(self):
        reg.add_mr(SID, MR1)
        self.assertTrue(reg.set_todo_items(SID, ["A", "B"]))
        self.assertTrue(reg.set_todo_items(SID, ["[next] C"]))
        self.assertFalse(reg.set_todo_items(SID, ["[next] C"]))
        data = reg.load(SID)
        self.assertEqual(data["todos"], [{"text": "C", "next": True}])
        self.assertTrue(data["todos_updated"])
        self.assertEqual([m["url"] for m in data["mrs"]], [MR1])

    def test_empty_items_clear_the_list(self):
        reg.set_todo_items(SID, ["A"])
        self.assertTrue(reg.set_todo_items(SID, []))
        self.assertEqual(reg.load(SID)["todos"], [])
        self.assertIsNone(reg.next_todo(reg.load(SID)))

    def test_old_registry_without_todos_reads_as_empty(self):
        os.makedirs(self.dir, exist_ok=True)
        with open(os.path.join(self.dir, SID + ".json"), "w") as fh:
            json.dump({"session_id": SID, "mrs": [], "notes": []}, fh)
        data = reg.load(SID)
        self.assertEqual(reg.visible_todos(data), [])
        self.assertIsNone(reg.next_todo(data))
        self.assertEqual(reg.load("inconnue")["todos"], [])

    def test_visible_todos_skips_malformed_items(self):
        data = {"todos": [{"text": "A", "next": True}, {"next": False}, "x", None]}
        self.assertEqual(reg.visible_todos(data), [{"text": "A", "next": True}])
        self.assertEqual(reg.visible_todos({"todos": "pas une liste"}), [])

    def test_split_then_takes_the_first_then_label_out_of_the_list(self):
        self.assertEqual(reg.split_then(["[then] Lancer le lot B", "[then] Autre"]), ([], "Lancer le lot B"))
        self.assertEqual(reg.split_then(["[next] Relire !5", "Merger"]), (["[next] Relire !5", "Merger"], None))

    def test_set_todo_items_stores_then_apart_and_clears_it_when_absent(self):
        reg.set_todo_items(SID, ["[then] Lancer le lot B"])
        data = reg.load(SID)
        self.assertEqual((data["todos"], reg.then_item(data)), ([], "Lancer le lot B"))
        reg.set_todo_items(SID, ["[next] Relire !5"])
        data = reg.load(SID)
        self.assertIsNone(reg.then_item(data))
        self.assertEqual([t["text"] for t in data["todos"]], ["Relire !5"])

    def test_then_item_of_an_old_or_broken_registry(self):
        self.assertIsNone(reg.then_item({}))
        self.assertIsNone(reg.then_item({"then": 3}))

    def test_set_todo_items_with_unsafe_session_id_writes_nothing(self):
        self.assertFalse(reg.set_todo_items("../x", ["A"]))
        self.assertFalse(reg.set_todo_items(None, ["A"]))
        self.assertFalse(os.path.exists(self.dir) and os.listdir(self.dir))

    def test_mrs_are_ignored_when_gitlab_is_disabled(self):
        self.configure(gitlab={"enabled": False})
        self.assertFalse(reg.add_mr(SID, MR1))
        self.assertEqual(reg.load(SID)["mrs"], [])

    def test_notes_are_ignored_when_notes_are_disabled(self):
        self.configure(notes={"enabled": False})
        self.assertFalse(reg.add_note(SID, self.note("B. Areas", "x.md"), True))

    def test_note_link_is_none_without_notes(self):
        self.configure(notes={"enabled": False})
        self.assertIsNone(reg.note_link("/x/a.md"))

    def test_registry_files_live_in_the_data_dir(self):
        reg.add_mr(SID, MR1)
        self.assertTrue(os.path.exists(os.path.join(self.dir, SID + ".json")))

    def test_purge_removes_old_files_only(self):
        reg.add_mr(SID, MR1)
        reg.add_mr("old", MR1)
        old = time.time() - 31 * 86400
        for name in ("old.json", "old.lock"):
            os.utime(os.path.join(self.dir, name), (old, old))
        reg.purge(30)
        self.assertTrue(os.path.exists(os.path.join(self.dir, f"{SID}.json")))
        self.assertFalse(os.path.exists(os.path.join(self.dir, "old.json")))
        self.assertFalse(os.path.exists(os.path.join(self.dir, "old.lock")))


STUB_GLAB = r'''#!/usr/bin/env python3
import json, os, sys, time
responses = json.load(open(os.environ["STUB_GLAB_RESPONSES"]))
iid = sys.argv[-1].rsplit("/", 1)[-1]
entry = responses.get(iid)
if entry is None:
    sys.exit(1)
time.sleep(entry.pop("_sleep", 0))
print(json.dumps(entry))
'''


class GlabStubCase(RegistryCase):
    def setUp(self):
        super().setUp()
        self.glab = os.path.join(self.root, "glab")
        with open(self.glab, "w") as fh:
            fh.write(STUB_GLAB)
        os.chmod(self.glab, 0o755)
        self.responses = os.path.join(self.root, "responses.json")
        os.environ["STUB_GLAB_RESPONSES"] = self.responses
        self.configure(notes=NOTES(self.vault), gitlab={"glab": self.glab})

    def respond(self, mapping):
        with open(self.responses, "w") as fh:
            json.dump(mapping, fh)


class RefreshTest(GlabStubCase):
    def test_refresh_updates_state_and_branches(self):
        reg.add_mr(SID, MR1)
        self.respond({"189": {"state": "merged", "title": "feat: x",
                              "source_branch": "feat/x", "target_branch": "develop"}})
        self.assertTrue(reg.needs_refresh(SID))
        reg.refresh(SID)
        mr = reg.load(SID)["mrs"][0]
        self.assertEqual(mr["state"], "merged")
        self.assertEqual(mr["source_branch"], "feat/x")
        self.assertIsNotNone(mr["checked_at"])
        self.assertFalse(reg.needs_refresh(SID))

    def test_merged_is_never_rechecked(self):
        reg.add_mr(SID, MR1)
        self.respond({"189": {"state": "merged"}})
        reg.refresh(SID)
        self.assertFalse(reg.needs_refresh(SID))
        self.respond({"189": {"state": "opened"}})
        reg.REFRESH_TTL = 0
        try:
            reg.refresh(SID)
        finally:
            reg.REFRESH_TTL = 120
        self.assertEqual(reg.load(SID)["mrs"][0]["state"], "merged")

    def test_a_merged_mr_without_its_merge_date_is_fetched_once_more(self):
        reg.add_mr(SID, MR1)
        self.respond({"189": {"state": "merged"}})
        reg.refresh(SID)
        data = reg.load(SID)
        del data["mrs"][0]["merged_at_missing"]
        data["mrs"][0]["checked_at"] = 0
        reg._write(data)
        self.respond({"189": {"state": "merged", "merged_at": "2026-11-25T10:00:00.000Z"}})
        reg.refresh(SID)
        self.assertEqual(reg.load(SID)["mrs"][0]["merged_at"], "2026-11-25T10:00:00.000Z")
        self.assertFalse(reg.needs_refresh(SID))

    def test_failure_keeps_previous_state(self):
        reg.add_mr(SID, MR1)
        self.respond({})
        reg.refresh(SID)
        mr = reg.load(SID)["mrs"][0]
        self.assertEqual(mr["state"], "opened")
        self.assertIsNone(mr["checked_at"])
        self.assertTrue(reg.needs_refresh(SID))

    def test_slow_glab_respects_timeout(self):
        reg.add_mr(SID, MR1)
        reg.add_mr(SID, MR2)
        self.respond({"189": {"state": "merged", "_sleep": 10},
                      "77": {"state": "closed", "_sleep": 10}})
        start = time.time()
        reg.refresh(SID, timeout=1)
        self.assertLess(time.time() - start, 3)
        self.assertEqual([m["state"] for m in reg.load(SID)["mrs"]], ["opened", "opened"])

    def test_timeout_holds_beyond_eight_mrs(self):
        responses = {}
        for i in range(20):
            reg.add_mr(SID, f"https://gitlab.com/arx-cf/r{i}/-/merge_requests/{i + 1}")
            responses[str(i + 1)] = {"state": "merged", "_sleep": 10}
        self.respond(responses)
        start = time.time()
        reg.refresh(SID, timeout=1)
        self.assertLess(time.time() - start, 2.5)


OTHER = "99999999-8888-7777-6666-555555555555"
DM141 = "https://gitlab.com/arx-cf/dm-api/-/merge_requests/141"
CM12 = "https://gitlab.com/arx-cf/client-manager/-/merge_requests/12"


class TodoLinkTest(RegistryCase):
    def test_an_item_citing_a_merge_request_of_the_session_is_linked(self):
        reg.add_mr(SID, DM141)
        reg.set_todo_items(SID, ["Relire et merger dm-api !141 avant la release", "Prévenir Arnaud"])
        linked, plain = reg.load(SID)["todos"]
        self.assertEqual([m["url"] for m in linked["mrs"]], [DM141])
        self.assertNotIn("mrs", plain)

    def test_a_merge_request_of_another_session_is_linked(self):
        reg.add_mr(OTHER, CM12)
        reg.set_todo_items(SID, ["Relire client-manager !12"])
        self.assertEqual([m["url"] for m in reg.load(SID)["todos"][0]["mrs"]], [CM12])

    def test_a_bare_iid_or_a_word_that_is_no_repo_links_a_unique_merge_request(self):
        reg.add_mr(SID, DM141)
        reg.add_mr(SID, MR1)
        reg.set_todo_items(SID, ["Merger !141", "Relire atlas-api!189"])
        self.assertEqual([[m["url"] for m in t["mrs"]] for t in reg.load(SID)["todos"]], [[DM141], [MR1]])

    def test_a_full_url_is_linked(self):
        reg.add_mr(SID, DM141)
        reg.set_todo_items(SID, ["Relire " + DM141])
        self.assertEqual([m["url"] for m in reg.load(SID)["todos"][0]["mrs"]], [DM141])

    def test_an_item_with_one_unknown_reference_is_not_linked(self):
        reg.add_mr(SID, DM141)
        reg.set_todo_items(SID, ["Relire dm-api !141 et client-manager !12", "Relire ops !55"])
        self.assertEqual([t.get("mrs") for t in reg.load(SID)["todos"]], [None, None])

    def test_another_known_repo_never_borrows_the_iid(self):
        reg.add_mr(SID, DM141)
        reg.add_mr(SID, "https://gitlab.com/arx-cf/ops/-/merge_requests/98")
        reg.set_todo_items(SID, ["Relire ops !141"])
        self.assertNotIn("mrs", reg.load(SID)["todos"][0])

    def test_an_item_whose_merge_requests_are_all_merged_is_hidden(self):
        reg.add_mr(SID, DM141)
        reg.add_mr(OTHER, CM12)
        reg.set_todo_items(SID, ["[next] Sync ArgoCD dm-api", "Merger dm-api !141 et client-manager !12"])
        data = reg.load(SID)
        data["mrs"][0]["state"] = "merged"
        self.assertEqual(len(reg.visible_todos(data)), 2)
        data["todos"][1]["mrs"][1]["state"] = "merged"
        self.assertEqual([t["text"] for t in reg.visible_todos(data)], ["Sync ArgoCD dm-api"])

    def test_an_item_whose_merge_requests_are_merged_or_closed_is_hidden(self):
        reg.add_mr(SID, DM141)
        reg.add_mr(OTHER, CM12)
        reg.set_todo_items(SID, ["[next] Sync ArgoCD dm-api", "Merger dm-api !141 et client-manager !12"])
        data = reg.load(SID)
        data["mrs"][0]["state"] = "closed"
        self.assertEqual(len(reg.visible_todos(data)), 2)
        data["todos"][1]["mrs"][1]["state"] = "merged"
        self.assertEqual([t["text"] for t in reg.visible_todos(data)], ["Sync ArgoCD dm-api"])

    def test_the_state_of_the_session_merge_request_wins_over_the_snapshot(self):
        reg.add_mr(SID, DM141)
        reg.set_todo_items(SID, ["[next] Merger dm-api !141"])
        data = reg.load(SID)
        data["mrs"][0]["state"] = "merged"
        self.assertEqual(reg.visible_todos(data), [])
        self.assertIsNone(reg.next_todo(data))


class LinkedRefreshTest(GlabStubCase):
    def test_refresh_updates_the_snapshot_of_a_merge_request_of_another_session(self):
        reg.add_mr(OTHER, CM12)
        reg.set_todo_items(SID, ["Merger client-manager !12"])
        self.respond({"12": {"state": "merged"}})
        self.assertTrue(reg.needs_refresh(SID))
        reg.refresh(SID)
        self.assertEqual(reg.visible_todos(reg.load(SID)), [])
        self.assertFalse(reg.needs_refresh(SID))


class RefreshAllTest(GlabStubCase):
    def age(self, sid, hours):
        path = os.path.join(self.dir, sid + ".json")
        with open(path) as fh:
            data = json.load(fh)
        data["updated"] = (__import__("datetime").datetime.now()
                           - __import__("datetime").timedelta(hours=hours)).isoformat(timespec="seconds")
        with open(path, "w") as fh:
            json.dump(data, fh)

    def test_refreshes_the_recent_sessions_and_keeps_their_activity_date(self):
        reg.add_mr(SID, MR1)
        reg.add_mr(OTHER, DM141)
        self.age(OTHER, 30)
        before = reg.load(SID)["updated"]
        self.respond({"189": {"state": "merged"}, "141": {"state": "merged"}})
        reg.refresh_all()
        self.assertEqual(reg.load(SID)["mrs"][0]["state"], "merged")
        self.assertEqual(reg.load(SID)["updated"], before)
        self.assertEqual(reg.load(OTHER)["mrs"][0]["state"], "opened")

    def test_does_nothing_while_another_refresh_holds_the_lock(self):
        reg.add_mr(SID, MR1)
        self.respond({"189": {"state": "merged"}})
        import fcntl
        os.makedirs(self.dir, exist_ok=True)
        with open(os.path.join(self.dir, "refresh-all.lock"), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            reg.refresh_all()
        self.assertEqual(reg.load(SID)["mrs"][0]["state"], "opened")

    def test_spawn_refresh_is_throttled(self):
        with mock.patch.object(reg.subprocess, "Popen") as popen:
            SPAWN_REFRESH()
            SPAWN_REFRESH()
        self.assertEqual(popen.call_count, 1)
        argv = popen.call_args.args[0]
        self.assertEqual(argv[-1], "refresh-all")
        self.assertTrue(popen.call_args.kwargs.get("start_new_session"))


class PastTodosTest(RegistryCase):
    def test_actions_leaving_the_list_are_kept_newest_first(self):
        reg.set_todo_items(SID, ["[next] A", "B", "C"])
        reg.set_todo_items(SID, ["[next] B"])
        reg.set_todo_items(SID, ["[next] D"])
        past = reg.load(SID)["past_todos"]
        self.assertEqual([item["text"] for item in past], ["B", "A", "C"])
        self.assertTrue(all(item["at"] for item in past))

    def test_an_action_coming_back_leaves_the_past(self):
        reg.set_todo_items(SID, ["[next] A"])
        reg.set_todo_items(SID, ["[next] B"])
        reg.set_todo_items(SID, ["[next] A"])
        self.assertEqual([item["text"] for item in reg.load(SID)["past_todos"]], ["B"])

    def test_the_past_is_capped(self):
        for n in range(reg.PAST_TODOS + 5):
            reg.set_todo_items(SID, ["[next] action %d" % n])
        self.assertEqual(len(reg.load(SID)["past_todos"]), reg.PAST_TODOS)


class FetchStateTest(unittest.TestCase):
    def test_reads_the_pipeline_merge_status_and_comments(self):
        body = {"state": "opened", "title": "t", "source_branch": "s", "target_branch": "d",
                "detailed_merge_status": "not_approved", "user_notes_count": 3,
                "head_pipeline": {"status": "running"}}
        done = mock.Mock(stdout=json.dumps(body))
        with mock.patch("subprocess.run", return_value=done):
            result = adapters.gitlab().fetch_state("https://gitlab.com/g/p/-/merge_requests/1", 10)
        self.assertEqual((result["pipeline"], result["detailed_merge_status"], result["user_notes_count"]),
                         ("running", "not_approved", 3))


@unittest.skipUnless(os.environ.get("SESSION_REGISTRY_CONTRACT_MR"), "contrôle de contrat glab réel")
class GlabContractTest(unittest.TestCase):
    def test_real_glab_api_returns_expected_fields(self):
        url = os.environ["SESSION_REGISTRY_CONTRACT_MR"]
        result = adapters.gitlab().fetch_state(url, 10)
        self.assertIn(result["state"], {"opened", "closed", "merged", "locked"})
        self.assertTrue(result["source_branch"])
        self.assertTrue(result["target_branch"])
        self.assertTrue(result["title"])


if __name__ == "__main__":
    unittest.main()
