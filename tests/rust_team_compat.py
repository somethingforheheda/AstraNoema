"""Run the Rust contracts with or without its optional private AI worker."""

import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

if __name__ == "__main__":
    os.chdir(ROOT)
    os.environ.setdefault("BOUNDLESS_TEST_AI", "0")
    # Import only the project test plugin. The HTTP driver already owns the event loop.
    os.environ["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = "1"
    sys.path.insert(0, str(ROOT))
    omit = [
        "test_codex_mcp_login",
        "test_layout_chat",
        "test_menu_native_agent",
    ]
    suites = [
        "create_in_space",
        "site_accounts",
        "storage_quota",
        "workspace",
        "policies",
        "access_paths",
        "workspaces",
        "live",
        "portraits",
        "oauth",
        "remote_mcp",
        "mcp_writes",
        "page_layout",
        "mcp_history",
        "tool_policy",
        "restore_roundtrip",
        "concurrent_order",
    ]
    selected = sys.argv[1:]
    if selected == ["--ai"]:
        os.environ["BOUNDLESS_TEST_AI"] = "1"
        selected = [
            "tests/team/rust_wire.py",
            "tests/team/test_retrieval.py",
            "tests/team/test_ai.py::test_search_fragments_and_private_ai",
            "tests/team/test_pdf_evidence.py",
            "tests/team/test_proposal_contract.py",
            "tests/team/test_gallery_covers.py::test_cover_mode_roundtrip_and_invalid_combinations",
            "tests/team/test_gallery_covers.py::test_sidebar_new_record_uses_selected_saved_image_and_undo",
            "tests/team/test_page_layout.py::test_layout_chat_column_subtree",
            "tests/team/test_page_layout.py::test_menu_native_agent_multi_step_dashboard",
            "tests/team/test_page_layout.py::test_menu_native_agent_links_child_database_with_multiple_views",
            "tests/team/test_agent_handoff.py",
            "tests/team/test_ai.py::test_provider_probe_rejects_stale_form_and_lists_models_without_charging",
            "tests/team/test_ai.py::test_legacy_undo_uses_saved_version_when_chat_gone",
            "tests/team/test_workspace_usage.py::test_legacy_secondary_commit_quarantine_and_post_quarantine_fire",
            "tests/team/test_workspace_usage.py::test_worker_receipts_authorizer_guard_and_bg_work",
            "tests/team/test_workspace_usage.py::test_secondary_federated_ai_quota_and_billing_isolation",
            "tests/team/test_workspace_usage.py::test_stream_cannot_save_after_revocation",
            "tests/team/test_workspace_usage.py::test_primary_reply_ignores_only_registry_removal",
            "tests/team/test_http_consistency.py",
            "tests/team/test_maintenance.py",
            "tests/team/test_ai.py::test_agent_plan",
            "tests/team/test_ai.py::test_edit_requested_selection_only",
            "tests/team/test_ai.py::test_long_context_is_complete_or_explicitly_rejected",
            "tests/team/test_ai.py::test_multi_step_agent_query_insert_review_and_undo",
            "tests/team/test_ai.py::test_dragged_scope_projections_plans_and_safe_undo",
            "tests/team/test_ai.py::test_plan_outdated",
            "tests/team/test_ai.py::test_plan_undo",
            "tests/team/test_ai.py::test_plan_undo_cannot_overwrite_a_later_edit",
            "tests/team/test_ai.py::test_select_independent_records_and_confirm_audience",
            "tests/team/test_ai.py::test_new_provider_group_resets_old_models_and_pauses_tasks",
            "tests/team/test_ai.py::test_chat_review_defaults_private_undo_and_replay",
            "tests/team/test_ai_insert.py::test_real_chat_review_grant_follows_pages_until_revoked",
            "tests/team/test_ai_insert.py::test_empty_public_chat_offer_can_be_withdrawn_before_approval_arrives",
            "tests/team/test_ai.py::test_no_automatic_edits_without_explicit_private_scope",
            "tests/team/test_ai.py::test_dashboard_stream_is_a_preview_until_accepted",
            "tests/team/test_ai.py::test_avatar_and_profile_for_shared_agent",
            "tests/team/test_ai.py::test_real_step_metadata_and_private_search",
            "tests/team/test_ai.py::test_review_existing_text_and_trash_are_always_manual",
            "tests/team/test_ai.py::test_review_private_database_write_and_shared_record",
            "tests/team/test_ai.py::test_review_invite_and_readonly_guest_do_not_auto_execute",
            "tests/team/test_ai.py::test_only_plain_private_additions_are_eligible",
            "tests/team/test_ai.py::test_history_remembers_readonly_but_not_automatic_permission",
            "tests/team/test_ai.py::test_responses_readonly_and_no_shared_autowrite",
            "tests/team/test_ai.py::test_layout_tool_cannot_rewrite_content_or_escape_scope",
            "tests/team/test_ai.py::test_selection_is_a_write_boundary_even_for_other_attached_pages_and_replace_all",
            "tests/team/test_ai.py::test_site_icon_is_served_to_logged_out_visitors_without_note_access",
            "tests/team/test_ai.py::test_wave18_ai_prefs_validation_review_result_and_automation_mentions",
            "tests/team/test_ai.py::test_wave19_ai_native_charts_page_design_and_shared_agents_guards",
            "tests/team/test_shared_agents.py::test_member_write_rechecks_approval_and_tracks_outcome",
            "tests/team/test_shared_agents.py::test_schedule_and_event_coexist_but_only_charge_the_owner",
            "tests/team/test_shared_agents.py::test_copied_site_clears_live_approvals",
            "tests/team/test_chat_trace.py::test_same_id_across_modes_private_lookup_and_deletion",
            "tests/team/test_chat_trace.py::test_rejected_or_guessed_thread_is_not_a_credential",
            "tests/team/test_chat_trace.py::test_unsaved_writing_creates_no_diagnostic_traces",
            "tests/team/test_ai.py::test_model_visibility",
            "tests/team/test_ai.py::test_job_uses_own_authorized_pages_and_can_pause",
            "tests/team/test_ai.py::test_sources_only",
            "tests/team/test_ai.py::test_ai_policy_covers_database_and_its_records",
        ]
    sys.path.insert(0, str(ROOT / "tests/team"))
    try:
        sys.exit(
            pytest.main(
                [
                    "-q",
                    "-p",
                    "pytest_asyncio.plugin",
                    "--tb=short",
                    *(
                        selected
                        if selected
                        else [
                            "-k",
                            "not (" + " or ".join(omit) + ")",
                            *["tests/team/test_" + s + ".py" for s in suites],
                        ]
                    ),
                ],
            )
        )
    finally:
        from native import clean
        clean()
