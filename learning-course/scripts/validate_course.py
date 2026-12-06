#!/usr/bin/env python3
"""Validate a schema-v3 learning-course package and its explicit HTML contract."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from validate_assets import validate_asset_package, validate_wiring, validate_data
import course_layout


REQUIRED_DIRS = ("lessons", "assets", "reference", "records", "exports")
REQUIRED_FILES = ("course.yaml", "PLAN.md", "INDEX.md", "index.html")
LINK_RE = re.compile(r"(?:href|src)\s*=\s*[\"']([^\"']+)[\"']", re.I)
LESSON_RE = re.compile(r"^(\d{4})-[a-z0-9\u4e00-\u9fff-]+\.html$", re.I)
PHASES = {"diagnostic", "designing", "teaching", "awaiting_evidence", "review_due", "recovery"}
STATUSES = {"draft", "active", "paused", "complete"}
COGNITIVE_LEVELS = {"remember", "understand", "apply", "analyze", "evaluate", "create"}
EVIDENCE_STRENGTHS = {"weak", "medium", "strong"}
REPO_ROOT = Path(__file__).resolve().parents[2]
VIZ_REGISTRY_PATH = Path(__file__).resolve().parents[1] / "kit" / "viz" / "adapters.json"
RECORD_SCHEMA_PATH = REPO_ROOT / "shared" / "schemas" / "record.schema.yaml"
SHARED_RECORD_VALIDATOR = REPO_ROOT / "shared" / "scripts" / "validate_record.py"
if str(SHARED_RECORD_VALIDATOR.parent) not in sys.path:
    sys.path.insert(0, str(SHARED_RECORD_VALIDATOR.parent))
# Only used when shared/schemas/record.schema.yaml cannot be read; the load failure
# itself is reported as an error, so the schema stays the source of truth.
FALLBACK_VOCABULARIES = {
    "mastery": ["unseen", "recognition", "application", "transfer", "uncertain"],
    "assessment_status": ["pending", "finalized"],
}
CONDITIONAL_VALUES = {
    "retrieval": {"required", "not-applicable"},
    "feedback": {"required", "not-applicable"},
    "source-status": {"verified", "not-needed", "unverified"},
    "answer-status": {"provided", "not-applicable"},
}


def data_value(body: str, name: str) -> str | None:
    match = re.search(rf"data-{re.escape(name)}\s*=\s*[\"']([^\"']*)[\"']", body, re.I)
    return match.group(1).strip().lower() if match else None


def has_data_role(body: str, role: str) -> bool:
    return re.search(rf"data-role\s*=\s*[\"'][^\"']*\b{re.escape(role)}\b[^\"']*[\"']", body, re.I) is not None


def load_record_vocabularies(errors: list[str]) -> dict[str, object]:
    """Load enum vocabularies from the unified record schema (source of truth)."""
    try:
        import yaml  # type: ignore
    except ImportError:
        errors.append("--strict-schema requires PyYAML")
        return dict(FALLBACK_VOCABULARIES)
    try:
        schema = yaml.safe_load(RECORD_SCHEMA_PATH.read_text(encoding="utf-8"))
    except Exception as exc:
        errors.append(f"record schema cannot be loaded from {RECORD_SCHEMA_PATH}: {exc}")
        return dict(FALLBACK_VOCABULARIES)
    if not isinstance(schema, dict):
        errors.append("record schema root must be a mapping")
        return dict(FALLBACK_VOCABULARIES)
    vocabularies = schema.get("vocabularies")
    if not isinstance(vocabularies, dict) or not vocabularies:
        errors.append("record schema does not define vocabularies")
        return dict(FALLBACK_VOCABULARIES)
    return vocabularies


def run_shared_record_validator(record_path: Path, errors: list[str]) -> None:
    """Delegate per-record frontmatter validation to the shared validator.

    Non-zero exit means invalid; its ERROR lines are surfaced as errors while
    WARN lines stay non-fatal (legacy records without new common fields).
    """
    if not SHARED_RECORD_VALIDATOR.is_file():
        errors.append(f"shared record validator is missing: {SHARED_RECORD_VALIDATOR}")
        return
    try:
        completed = subprocess.run(
            [sys.executable, str(SHARED_RECORD_VALIDATOR), str(record_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as exc:
        errors.append(f"record validator could not run for {record_path.name}: {exc}")
        return
    lines = [line.strip() for line in (completed.stdout + completed.stderr).splitlines() if line.strip()]
    for line in lines:
        if line.startswith("WARN:"):
            print(f"RECORD WARNING ({record_path.name}): {line[len('WARN:'):].strip()}")
    if completed.returncode == 0:
        return
    reported = False
    for line in lines:
        if line.startswith(("ERROR:", "FAIL")):
            errors.append(f"{record_path.name}: {line}")
            reported = True
    if not reported:
        errors.append(f"{record_path.name}: shared record validator exited with {completed.returncode}")


def is_legacy_record(metadata: dict[str, object]) -> bool:
    """True when a finalized record predates the additive common fields.

    The contract is additive: old records lacking attempted_at/source_backed/
    synthetic keep validating through the local checks only, with no auto
    migration; records carrying the new fields get full contract validation.
    """
    return all(metadata.get(field) is None for field in ("attempted_at", "source_backed", "synthetic"))


def validate_record(root: Path, value: object, label: str, errors: list[str]) -> Path | None:
    if not isinstance(value, str) or not value:
        errors.append(f"{label} must be a records/ path")
        return None
    target = (root / value).resolve()
    try:
        target.relative_to((root / "records").resolve())
    except ValueError:
        errors.append(f"{label} escapes records/: {value}")
        return None
    if not target.is_file():
        errors.append(f"{label} does not exist: {value}")
        return None
    return target


def record_metadata(path: Path, yaml: object, label: str, errors: list[str]) -> dict[str, object] | None:
    text = path.read_text(encoding="utf-8", errors="replace")
    if not text.startswith("---\n"):
        errors.append(f"{label} is missing YAML frontmatter")
        return None
    split = course_layout.split_frontmatter(text)
    if split is None:
        errors.append(f"{label} has invalid YAML frontmatter")
        return None
    try:
        metadata = yaml.safe_load(split[0]) or {}  # type: ignore[attr-defined]
    except Exception as exc:
        errors.append(f"{label} frontmatter cannot be parsed: {exc}")
        return None
    if not isinstance(metadata, dict):
        errors.append(f"{label} frontmatter must be a mapping")
        return None
    if metadata.get("assessment_status") == "finalized":
        if any(marker in text for marker in ("待 Agent", "待判断", "待补充")):
            errors.append(f"{label} finalized record still contains assessment placeholders")
        # 正文四段（record-contract.md）：原始反馈 / 可观察行为 / Agent 判断 / 下一步。
        # 旧版记录缺段只警告，沿用"契约只增不改"的豁免口径。
        missing_sections = [
            name for name in ("学习者原始反馈", "可观察行为", "Agent 判断", "下一步")
            if not re.search(rf"^## {name}\s*$", text, re.M)
        ]
        if missing_sections and is_legacy_record(metadata):
            print(f"RECORD WARNING ({label}): legacy finalized record lacks body section(s): {', '.join(missing_sections)}")
        elif missing_sections:
            errors.append(f"{label} finalized record is missing body section(s): {', '.join(missing_sections)}")
    return metadata


def validate_yaml_schema(
    path: Path,
    root: Path,
    lesson_numbers: list[int],
    lesson_objectives: set[str],
    errors: list[str],
    warnings: list[str],
    chapters: list[dict] | None = None,
    numbers_by_chapter: dict[str, list[int]] | None = None,
    objective_chapters: dict[str, str] | None = None,
) -> None:
    chapters = chapters or []
    numbers_by_chapter = numbers_by_chapter or {}
    objective_chapters = objective_chapters or {}
    try:
        import yaml  # type: ignore
        from validate_record import independence_error
    except ImportError:
        errors.append("--strict-schema requires PyYAML")
        return
    vocabularies = load_record_vocabularies(errors)
    mastery_vocab = vocabularies.get("mastery")
    mastery_values = set(mastery_vocab) if isinstance(mastery_vocab, list) else set(FALLBACK_VOCABULARIES["mastery"])
    status_vocab = vocabularies.get("assessment_status")
    assessment_statuses = (
        set(status_vocab) if isinstance(status_vocab, list) else set(FALLBACK_VOCABULARIES["assessment_status"])
    )
    try:
        state = yaml.safe_load(path.read_text(encoding="utf-8"))
    except Exception as exc:
        errors.append(f"course.yaml cannot be parsed: {exc}")
        return
    if not isinstance(state, dict):
        errors.append("course.yaml root must be a mapping")
        return
    if state.get("schema_version") != 3:
        errors.append(f"course.yaml must use schema_version 3, got {state.get('schema_version')!r}")
    if state.get("status") not in STATUSES:
        errors.append(f"invalid status: {state.get('status')!r}")
    if state.get("phase") not in PHASES:
        errors.append(f"invalid phase: {state.get('phase')!r}")
    current_lesson = state.get("current_lesson")
    if not isinstance(current_lesson, int):
        errors.append("current_lesson must be an integer")
    elif current_lesson < 0:
        errors.append("current_lesson must be >= 0")
    elif chapters:
        # A chaptered course restarts numbering per chapter, so the top-level
        # value is the total delivered across chapters, not a lesson file number.
        delivered = sum(len(values) for values in numbers_by_chapter.values())
        if current_lesson > delivered:
            errors.append(f"current_lesson {current_lesson} exceeds the {delivered} delivered lessons")
    elif current_lesson > 0 and current_lesson not in lesson_numbers:
        errors.append(f"current_lesson {current_lesson:04d} has no matching lesson file")

    chapter_ids: set[str] = set()
    id_to_label = {chapter.get("id") or chapter.get("label"): chapter.get("label") for chapter in chapters}
    for chapter in chapters:
        label = chapter.get("label") or ""
        chapter_id = chapter.get("id") or label
        if not label:
            errors.append("chapters[] entry needs a label")
            continue
        if chapter_id in chapter_ids:
            errors.append(f"duplicate chapter id: {chapter_id}")
        chapter_ids.add(chapter_id)
        for key in ("lesson_dir", "records_dir"):
            value = chapter.get(key)
            if value and not (root / str(value).replace("\\", "/")).is_dir():
                errors.append(f"chapters[{label}].{key} does not exist: {value}")
        chapter_current = chapter.get("current_lesson")
        known = numbers_by_chapter.get(label, [])
        if chapter_current is None:
            warnings.append(f"chapters[{label}] has no current_lesson")
        elif not isinstance(chapter_current, int) or chapter_current < 0:
            errors.append(f"chapters[{label}].current_lesson must be a non-negative integer")
        elif chapter_current > 0 and chapter_current not in known:
            errors.append(
                f"chapters[{label}].current_lesson {chapter_current:04d} has no matching lesson under lessons/{label}/"
            )
    if isinstance(state.get("chapters"), list) and not chapters:
        errors.append("chapters[] entries must be mappings with a label")
    if not isinstance(state.get("learner"), dict):
        errors.append("schema v3 requires learner mapping")
    for removed in ("feedback_status", "mode", "roadmap", "next_lesson", "checkpoint", "mastery"):
        if removed in state:
            errors.append(f"schema v3 removed top-level field: {removed}")

    def check_diagnostic(value: object, label: str) -> None:
        if not isinstance(value, dict):
            errors.append(f"{label} must be a mapping")
            return
        if value.get("status") not in {"pending", "complete", "skipped"}:
            errors.append(f"invalid {label} status: {value.get('status')!r}")
        if value.get("record") is not None:
            validate_record(root, value.get("record"), f"{label}.record", errors)

    diagnostic = state.get("diagnostic")
    chaptered_diagnostics = bool(chapters) and all(isinstance(chapter.get("diagnostic"), dict) for chapter in chapters)
    if diagnostic is None and chaptered_diagnostics:
        for chapter in chapters:
            check_diagnostic(chapter.get("diagnostic"), f"chapters[{chapter.get('label')}].diagnostic")
    else:
        check_diagnostic(diagnostic, "diagnostic")
        if chaptered_diagnostics:
            for chapter in chapters:
                check_diagnostic(chapter.get("diagnostic"), f"chapters[{chapter.get('label')}].diagnostic")

    last_feedback = state.get("last_feedback")
    if last_feedback is not None:
        validate_record(root, last_feedback, "last_feedback", errors)

    objectives = state.get("objectives", [])
    objective_ids: set[str] = set()
    if not isinstance(objectives, list):
        errors.append("objectives must be a list")
    else:
        for index, objective in enumerate(objectives):
            if not isinstance(objective, dict):
                errors.append(f"objectives[{index}] must be a mapping")
                continue
            objective_id = objective.get("id")
            if not isinstance(objective_id, str) or not objective_id:
                errors.append(f"objectives[{index}] missing id")
            elif objective_id in objective_ids:
                errors.append(f"duplicate objective id: {objective_id}")
            else:
                objective_ids.add(objective_id)
            objective_chapter = objective.get("chapter")
            if objective_chapter is not None:
                if objective_chapter not in chapter_ids:
                    errors.append(f"objectives[{index}] references unknown chapter {objective_chapter!r}")
                elif objective_id in objective_chapters:
                    lesson_label = objective_chapters[objective_id]
                    expected_label = id_to_label.get(objective_chapter, objective_chapter)
                    if lesson_label and lesson_label != expected_label:
                        errors.append(
                            f"objectives[{index}] chapter {objective_chapter!r} but the lesson declaring "
                            f"{objective_id} lives under lessons/{lesson_label}/"
                        )
            mastery = objective.get("mastery")
            if mastery not in mastery_values:
                errors.append(f"objectives[{index}] has invalid mastery")
            cognitive = objective.get("cognitive_level")
            if cognitive is not None and cognitive not in COGNITIVE_LEVELS:
                errors.append(f"objectives[{index}] has invalid cognitive_level")
            evidence = objective.get("evidence", [])
            if not isinstance(evidence, list):
                errors.append(f"objectives[{index}].evidence must be a list")
                continue
            if mastery in {"recognition", "application", "transfer"} and not evidence:
                errors.append(f"objectives[{index}] mastery {mastery!r} requires evidence")
            supports_current_mastery = False
            for evidence_index, item in enumerate(evidence):
                if not isinstance(item, dict):
                    errors.append(f"objectives[{index}].evidence[{evidence_index}] must be a mapping")
                    continue
                label = f"objectives[{index}].evidence[{evidence_index}]"
                target = validate_record(root, item.get("record"), f"{label}.record", errors)
                if not isinstance(item.get("type"), str) or not item.get("type"):
                    errors.append(f"{label} missing type")
                if item.get("strength") not in EVIDENCE_STRENGTHS:
                    errors.append(f"{label} invalid strength")
                evidence_mastery = item.get("mastery")
                if evidence_mastery not in mastery_values - {"unseen", "uncertain"}:
                    errors.append(f"{label} invalid or missing mastery")
                if evidence_mastery == mastery:
                    supports_current_mastery = True
                if target is not None:
                    metadata = record_metadata(target, yaml, label, errors)
                    if metadata is not None:
                        issue = independence_error(metadata, evidence_mastery)
                        if issue:
                            if metadata.get("independence") is None:
                                warnings.append(f"{label}: legacy independence unknown; {issue}; arrange independent verification")
                            else:
                                errors.append(f"{label}: {issue}")
                        if metadata.get("assessment_status") == "finalized":
                            if is_legacy_record(metadata):
                                print(
                                    f"RECORD NOTE ({target.name}): legacy record without new common "
                                    "fields; shared contract validation skipped"
                                )
                            else:
                                run_shared_record_validator(target, errors)
                        status = metadata.get("assessment_status")
                        if status not in assessment_statuses:
                            errors.append(f"{label} invalid assessment_status: {status!r}")
                        if metadata.get("record_schema") != 1 or status != "finalized":
                            errors.append(f"{label} must reference a finalized record_schema 1 record")
                        if metadata.get("evidence_type") != item.get("type"):
                            errors.append(f"{label} type disagrees with record frontmatter")
                        if metadata.get("evidence_strength") != item.get("strength"):
                            errors.append(f"{label} strength disagrees with record frontmatter")
                        supported = metadata.get("supported_objectives")
                        supported_pairs = {
                            (entry.get("id"), entry.get("mastery"))
                            for entry in supported
                            if isinstance(entry, dict)
                        } if isinstance(supported, list) else set()
                        if (objective_id, evidence_mastery) not in supported_pairs:
                            errors.append(f"{label} record does not support {objective_id}={evidence_mastery}")
            if mastery in {"recognition", "application", "transfer"} and evidence and not supports_current_mastery:
                errors.append(f"objectives[{index}] current mastery {mastery!r} lacks matching evidence")

    missing_objectives = sorted(lesson_objectives - objective_ids)
    for objective_id in missing_objectives:
        errors.append(f"lesson references unknown objective: {objective_id}")

    if state.get("status") == "complete" and (
        not isinstance(objectives, list)
        or not objectives
        or any(
            not isinstance(item, dict)
            or item.get("mastery") in {"unseen", "uncertain", None}
            or not item.get("evidence")
            for item in objectives
        )
    ):
        errors.append("status complete requires evidence-backed mastery for every objective")

    queue = state.get("review_queue", [])
    if not isinstance(queue, list):
        errors.append("review_queue must be a list")
    else:
        for index, item in enumerate(queue):
            if not isinstance(item, dict):
                errors.append(f"review_queue[{index}] must be a mapping")
                continue
            for key in ("objective_id", "due_at", "interval_days", "review_count"):
                if key not in item:
                    warnings.append(f"review_queue[{index}] missing {key}")
            if item.get("objective_id") not in objective_ids:
                errors.append(f"review_queue[{index}] references unknown objective")
            last_record = item.get("last_record")
            if last_record:
                label = f"review_queue[{index}].last_record"
                target = validate_record(root, last_record, label, errors)
                if target is not None:
                    metadata = record_metadata(target, yaml, label, errors)
                    if metadata is not None:
                        status = metadata.get("assessment_status")
                        if status != "finalized":
                            errors.append(f"{label} must reference a finalized review record")
                        elif not is_legacy_record(metadata):
                            run_shared_record_validator(target, errors)
                        record_objective = metadata.get("objective_id")
                        if record_objective is not None and record_objective != item.get("objective_id"):
                            errors.append(f"{label} references a different objective")


class ComponentParser(HTMLParser):
    """Collect element structure for the optional open-practice contracts."""
    VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self):
        super().__init__()
        self.nodes = []
        self.stack = []

    def handle_starttag(self, tag, attrs):
        node = {"tag": tag, "attrs": dict(attrs), "children": [], "text": ""}
        self.nodes.append(node)
        if self.stack:
            self.stack[-1]["children"].append(node)
        if tag not in self.VOID_TAGS:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self.VOID_TAGS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index]["tag"] == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        if self.stack:
            self.stack[-1]["text"] += data


def descendants(node):
    for child in node["children"]:
        yield child
        yield from descendants(child)


def validate_open_components(lesson: Path, body: str, errors: list[str]) -> None:
    parser = ComponentParser()
    parser.feed(body)
    tasks = [n for n in parser.nodes if set((n["attrs"].get("data-role") or "").split()) & {"teaching-target", "dialogue-practice"}]
    question_ids = []
    for task in tasks:
        attrs = task["attrs"]
        label = f"{lesson.name}: {attrs.get('data-question-id') or 'open component'}"
        question_ids.append(attrs.get("data-question-id"))
        if not attrs.get("data-question-id") or attrs.get("data-answer-kind") != "open":
            errors.append(f"{label} requires data-question-id and data-answer-kind=open")
        children = list(descendants(task))
        fields = [n for n in children if n["tag"] == "textarea"]
        labels = {n["attrs"].get("for") for n in children if n["tag"] == "label"}
        if not fields or any(not f["attrs"].get("id") or f["attrs"]["id"] not in labels for f in fields):
            errors.append(f"{label} requires labeled textarea answers")
        roles = (attrs.get("data-role") or "").split()
        if "dialogue-practice" in roles:
            turns = [n for n in children if "data-dialogue-turn" in n["attrs"]]
            ids = [n["attrs"].get("data-dialogue-turn") for n in turns]
            if not ids or any(not i for i in ids) or len(ids) != len(set(ids)):
                errors.append(f"{label} requires unique nonempty data-dialogue-turn ids")
            for turn in turns:
                contents = list(descendants(turn))
                if sum(n["tag"] == "textarea" for n in contents) != 1 or not any("data-dialogue-prompt" in n["attrs"] for n in contents):
                    errors.append(f"{label} each turn requires a prompt and one textarea")
                if turn["attrs"].get("data-guidance") not in {None, "with_hints", "ai_guided"}:
                    errors.append(f"{label} invalid data-guidance")
            if not any(n["tag"] == "button" and "data-dialogue-next" in n["attrs"] for n in children):
                errors.append(f"{label} missing data-dialogue-next button")
            if not any("data-dialogue-status" in n["attrs"] for n in children):
                errors.append(f"{label} missing data-dialogue-status")
        if "teaching-target" in roles:
            if not any(n["tag"] == "button" and "data-teaching-check" in n["attrs"] for n in children) or not any("data-teaching-key" in n["attrs"] for n in children):
                errors.append(f"{label} requires data-teaching-check button and data-teaching-key")
    if len(question_ids) != len(set(question_ids)):
        errors.append(f"{lesson.name}: duplicate open-practice question ids")


def get_extended_capabilities(course_root: Path) -> tuple[set[str], set[str]]:
    q_kinds: set[str] = set()
    v_kinds: set[str] = set()
    config_file = course_root / "assets" / "course" / "config.json"
    exts: list[dict[str, Any]] = []
    if config_file.exists():
        try:
            cfg = json.loads(config_file.read_text(encoding="utf-8"))
            if isinstance(cfg.get("extensions"), list):
                exts.extend(cfg["extensions"])
        except Exception:
            pass
    ext_file = course_root / "assets" / "course" / "extensions.json"
    if ext_file.exists():
        try:
            extra = json.loads(ext_file.read_text(encoding="utf-8"))
            if isinstance(extra, list):
                exts.extend(extra)
        except Exception:
            pass
    for ext in exts:
        provides = ext.get("provides", {})
        for qk in provides.get("questionKinds", []):
            q_kinds.add(qk)
        for vk in provides.get("vizKinds", []):
            v_kinds.add(vk)
    return q_kinds, v_kinds


def validate_visualizations(lesson: Path, body: str, errors: list[str]) -> None:
    course_root = lesson.resolve().parent.parent
    is_course_package = (course_root / "course.yaml").is_file()
    kit_lock_path = course_root / "assets" / "kit" / "kit.lock.json"
    is_kit_package = is_course_package and kit_lock_path.is_file()

    registry_path = course_root / "assets" / "visualizations" / "adapters.json" if is_course_package else VIZ_REGISTRY_PATH
    registry_kinds = {}
    ext_q_kinds, ext_v_kinds = get_extended_capabilities(course_root)
    kinds = {"chart", "relation", "timeline", "process", "spatial", "sequence", "table", "plot"} | ext_v_kinds

    kit_modules: dict[str, str] = {}
    if is_kit_package:
        try:
            kit_lock = json.loads(kit_lock_path.read_text(encoding="utf-8"))
            kit_modules = kit_lock.get("modules", {})
        except Exception:
            kit_modules = {}
    else:
        try:
            registry = json.loads(registry_path.read_text(encoding="utf-8"))
            if not isinstance(registry, dict) or not isinstance(registry.get("kinds"), dict):
                raise ValueError("registry kinds must be an object")
            registry_kinds = registry.get("kinds") or {}
            kinds = set(registry_kinds.keys())
        except (OSError, ValueError):
            if is_course_package:
                errors.append(f"{lesson.name}: missing or invalid course visualization registry")
            registry_kinds = {}
            kinds = {"chart", "relation", "timeline", "process", "spatial", "sequence", "table", "plot"}

    parser = ComponentParser()
    parser.feed(body)
    ids = [n["attrs"].get("id") for n in parser.nodes if n["attrs"].get("id")]
    links = {os.path.normpath(link.split("#", 1)[0]).replace("\\", "/") for link in LINK_RE.findall(body)}
    installed_optional: set[str] | None = None
    asset_manifest = course_root / "assets" / "asset-manifest.json"
    if is_course_package and not is_kit_package and asset_manifest.is_file():
        try:
            manifest = json.loads(asset_manifest.read_text(encoding="utf-8"))
            state = manifest.get("visualizations", {}) if isinstance(manifest, dict) else {}
            values = state.get("optional_kinds", []) if isinstance(state, dict) else []
            if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
                raise ValueError("optional_kinds must be a string list")
            installed_optional = set(values)
        except (OSError, ValueError):
            errors.append(f"{lesson.name}: invalid assets/asset-manifest.json")
    if is_course_package and any("data-visualization" in n["attrs"] for n in parser.nodes):
        validate_wiring(lesson, body, errors)
        if not is_kit_package and not asset_manifest.is_file():
            errors.append(f"{lesson.name}: missing assets/asset-manifest.json")
    for node in parser.nodes:
        kind = node["attrs"].get("data-visualization")
        if kind is None and node["tag"] == "kit-viz":
            # Dual-track: <kit-viz kind="..."> normalizes to data-visualization at runtime.
            kind = node["attrs"].get("kind")
        if kind is None:
            continue
        label = f"{lesson.name}: visualization {node['attrs'].get('id') or kind}"
        children = list(descendants(node))
        entry = registry_kinds.get(kind) if isinstance(registry_kinds, dict) else None
        if kind == "core":
            errors.append(f"{label}: 'core' is an infrastructure module and not a valid visualization kind")
        elif kind not in kinds:
            errors.append(f"{label} unsupported visualization type")
        elif is_kit_package:
            universal = {"table", "relation", "timeline", "process", "sequence"}
            if kind in universal and "viz.core" not in kit_modules and f"viz.kinds.{kind}" not in kit_modules:
                errors.append(f"{label} requires module viz.core in kit.lock.json")
            elif kind == "chart" and "viz.kinds.chart" not in kit_modules:
                errors.append(f"{label} requires module viz.kinds.chart in kit.lock.json")
            elif kind == "plot" and "viz.kinds.plot" not in kit_modules:
                errors.append(f"{label} requires module viz.kinds.plot in kit.lock.json")
            elif kind == "spatial" and "viz.kinds.spatial" not in kit_modules:
                errors.append(f"{label} requires module viz.kinds.spatial in kit.lock.json")
            source = node["attrs"].get("data-viz-source")
            if source and (not source.startswith("#") or not any(n["attrs"].get("id") == source[1:] and "data-learnkit" in n["attrs"] for n in parser.nodes)):
                errors.append(f"{label} data-viz-source requires an existing LearnKit id")
        elif is_course_package:
            module = entry.get("module") if isinstance(entry, dict) else None
            tier = entry.get("tier") if isinstance(entry, dict) else None
            if not isinstance(module, str) or not module:
                errors.append(f"{label} registry entry has no implementation module")
            else:
                module_path = course_root / "assets" / "visualizations" / module
                expected = os.path.relpath(module_path, lesson.parent).replace("\\", "/")
                if not module_path.is_file():
                    errors.append(f"{label} implementation module is missing: {module}")
                if os.path.normpath(expected).replace("\\", "/") not in links:
                    errors.append(f"{label} lesson does not load {expected}")
            if tier == "optional" and installed_optional is not None and kind not in installed_optional:
                errors.append(f"{label} optional kind is not installed in asset-manifest.json")
            if tier == "extension" and (not isinstance(module, str) or not module):
                errors.append(f"{label} extension kind requires an explicit module registration")
            css = os.path.relpath(course_root / "assets" / "visualizations" / "visualizations.css", lesson.parent).replace("\\", "/")
            if os.path.normpath(css).replace("\\", "/") not in links:
                errors.append(f"{label} lesson does not load {css}")
            source = node["attrs"].get("data-viz-source")
            if source and (not source.startswith("#") or not any(n["attrs"].get("id") == source[1:] and "data-learnkit" in n["attrs"] for n in parser.nodes)):
                errors.append(f"{label} data-viz-source requires an existing LearnKit id")
        if not node["attrs"].get("id") or ids.count(node["attrs"].get("id")) != 1:
            errors.append(f"{label} requires a unique id")
        configs = [n for n in children if "data-viz-config" in n["attrs"]]
        if len(configs) != 1 or configs[0]["tag"] != "script" or configs[0]["attrs"].get("type") != "application/json":
            errors.append(f"{label} requires one application/json data-viz-config")
        else:
            try:
                def reject_constant(value):
                    raise ValueError(f"non-finite JSON constant: {value}")
                config = json.loads(configs[0]["text"], parse_constant=reject_constant)
                if not isinstance(config, dict) or any(not isinstance(config.get(k), str) or not config[k].strip()
                                                       for k in ("model", "domain", "precision")):
                    errors.append(f"{label} requires model, domain and precision descriptions")
                elif kind == "chart" and not isinstance(config.get("traces"), list):
                    errors.append(f"{label} chart config requires traces")
                elif kind == "plot" and not (
                    isinstance(config.get("plot"), dict) and isinstance(config["plot"].get("marks"), list) and config["plot"]["marks"]
                ):
                    errors.append(f"{label} plot config requires non-empty plot.marks")
                elif kind == "relation" and not isinstance(config.get("nodes"), list):
                    errors.append(f"{label} relation config requires nodes")
                elif kind == "timeline" and not isinstance(config.get("events"), list):
                    errors.append(f"{label} timeline config requires events")
                elif kind == "process" and not isinstance(config.get("nodes"), list):
                    errors.append(f"{label} process config requires nodes")
                elif kind == "table" and (not isinstance(config.get("columns"), list) or not isinstance(config.get("rows"), list)):
                    errors.append(f"{label} table config requires columns and rows")
                elif kind == "sequence" and not isinstance(config.get("steps"), list) and not isinstance(config.get("input"), list):
                    errors.append(f"{label} sequence config requires steps or input")
                elif kind == "spatial" and not ((isinstance(config.get("matrix"), list) and isinstance(config.get("vector"), list)) or isinstance(config.get("shapes"), list)):
                    errors.append(f"{label} spatial config requires matrix/vector or shapes")
                if isinstance(config, dict): validate_data(kind, config)
            except (ValueError, TypeError) as exc:
                errors.append(f"{label} invalid JSON/config: {exc}")
        hosts = [n for n in children if "data-viz-host" in n["attrs"]]
        if len(hosts) != 1 or not hosts[0]["attrs"].get("id") or ids.count(hosts[0]["attrs"].get("id")) != 1:
            errors.append(f"{label} requires one uniquely identified data-viz-host")
        if not any("data-viz-status" in n["attrs"] and n["attrs"].get("role") == "status" for n in children):
            errors.append(f"{label} requires a data-viz-status with role=status")
        fallbacks = [n for n in children if "data-viz-fallback" in n["attrs"]]
        if not fallbacks or not any("".join(c["text"] for c in [f, *descendants(f)]).strip() for f in fallbacks) or any("hidden" in f["attrs"] for f in fallbacks):
            errors.append(f"{label} requires visible data-viz-fallback model and numeric/step description")
        if kind in {"spatial", "sequence"}:
            controls = [n for n in children if "data-viz-controls" in n["attrs"]]
            inputs = [n for c in controls for n in descendants(c) if n["tag"] == "input"]
            labels = {n["attrs"].get("for") for c in controls for n in descendants(c) if n["tag"] == "label"}
            expected = "number" if kind == "spatial" else "range"
            count = 2 if kind == "spatial" else 1
            if len(controls) != 1 or len(inputs) != count or any(n["attrs"].get("type") != expected or not n["attrs"].get("id") or n["attrs"]["id"] not in labels for n in inputs):
                errors.append(f"{label} requires labeled {expected} keyboard controls")
            if kind == "sequence" and any(not any(n["tag"] == "button" and key in n["attrs"] for n in children) for key in ("data-viz-prev", "data-viz-next")):
                errors.append(f"{label} requires previous/next step buttons")


def validate_answers_and_media(lesson: Path, body: str, errors: list[str], warnings: list[str] | None = None) -> None:
    parser = ComponentParser()
    parser.feed(body)
    ids = [n['attrs'].get('id') for n in parser.nodes if n['attrs'].get('id')]
    questions = []
    course_root = lesson.resolve().parent.parent
    ext_q_kinds, _ = get_extended_capabilities(course_root)
    modern_kinds = {"choice", "multi", "numeric", "fill", "open", "dialogue"} | ext_q_kinds

    for node in parser.nodes:
        attrs = node['attrs']
        tag = node['tag']
        classes = attrs.get('class', '').split()
        children = list(descendants(node))
        # Dual-track: <kit-question kind="..."> normalizes to data-kind at runtime,
        # so the validator accepts either spelling in authored HTML.
        kind = attrs.get('data-kind') or (attrs.get('kind') if tag == 'kit-question' else None)
        qid = attrs.get('data-question-id') or (attrs.get('question-id') if tag == 'kit-question' else None)
        is_modern = "question" in classes or kind in modern_kinds

        if is_modern:
            if not qid:
                errors.append(f"{lesson.name}: question missing data-question-id")
            else:
                questions.append(qid)
            label = f"{lesson.name}: question {qid or 'unnamed'}"
            if kind not in modern_kinds:
                errors.append(f"{label} invalid data-kind: {kind}")
            elif kind in ext_q_kinds:
                pass  # Registered extension question kind
            elif kind == "choice":
                options = [n for n in children if "data-option" in n["attrs"]]
                correct = [n for n in options if "data-correct" in n["attrs"]]
                if not options:
                    errors.append(f"{label} (choice) missing options with data-option")
                elif len(correct) != 1:
                    errors.append(f"{label} (choice) requires exactly 1 correct option, found {len(correct)}")
            elif kind == "multi":
                options = [n for n in children if "data-option" in n["attrs"]]
                correct = [n for n in options if "data-correct" in n["attrs"]]
                if not options:
                    errors.append(f"{label} (multi) missing options with data-option")
                elif len(correct) < 1:
                    errors.append(f"{label} (multi) requires at least 1 correct option, found {len(correct)}")
            elif kind == "numeric":
                try:
                    import math
                    expected = float(attrs['data-expected'])
                    tolerance = float(attrs.get('data-tolerance', '0'))
                    if not math.isfinite(expected) or not math.isfinite(tolerance) or tolerance < 0:
                        raise ValueError('invalid expected/tolerance')
                except (KeyError, ValueError, TypeError):
                    errors.append(f"{label} (numeric) requires valid expected number and non-negative tolerance")
            elif kind == "fill":
                try:
                    answers = json.loads(attrs.get('data-accepted', ''))
                    if not isinstance(answers, list) or not answers or not all(isinstance(v, str) and v.strip() for v in answers):
                        raise ValueError('accepted must be nonempty strings')
                except (KeyError, ValueError, TypeError):
                    errors.append(f"{label} (fill) requires data-accepted as JSON array of non-empty strings")
            elif kind == "dialogue":
                turn_lists = [n for n in children if 'data-turns' in n['attrs']]
                turn_items = [n for c in turn_lists for n in c['children'] if n['tag'] == 'li']
                if len(turn_items) < 2:
                    errors.append(f"{label} (dialogue) requires at least 2 dialogue turns in <ol data-turns>")
            elif kind == "open":
                has_stem = any('data-stem' in n['attrs'] for n in children)
                has_key_or_explain = any('data-key' in n['attrs'] or 'data-explain' in n['attrs'] for n in children) or any(n['tag'] == 'textarea' for n in children)
                if not has_stem:
                    errors.append(f"{label} (open) requires data-stem")
                if not has_key_or_explain:
                    errors.append(f"{label} (open) requires data-key or data-explain")

        elif attrs.get('data-answer-kind') in ('numeric', 'fill'):
            if warnings is not None:
                warnings.append(f"{lesson.name}: legacy data-answer-kind syntax is deprecated; use <section class=\"question\" data-kind=\"...\">")
            if attrs.get('data-question-id'):
                questions.append(attrs['data-question-id'])
            label = f"{lesson.name}: answer {attrs.get('data-question-id')}"
            inputs = [n for n in children if 'data-answer-input' in n['attrs']]
            labels = {n['attrs'].get('for') for n in children if n['tag']=='label'}
            if not attrs.get('data-question-id') or len(inputs)!=1 or not inputs[0]['attrs'].get('id') or ids.count(inputs[0]['attrs']['id']) != 1 or inputs[0]['attrs']['id'] not in labels:
                errors.append(f'{label} requires unique question id and labeled data-answer-input')
            if not any(n['tag']=='button' and 'data-answer-check' in n['attrs'] for n in children) or not any('answer-feedback' in n['attrs'].get('data-role','').split() for n in children):
                errors.append(f'{label} requires check button and answer-feedback')
            try:
                if attrs['data-answer-kind']=='numeric':
                    import math
                    expected = float(attrs['data-expected']); tolerance = float(attrs.get('data-tolerance','0'))
                    if not math.isfinite(expected) or not math.isfinite(tolerance) or tolerance<0: raise ValueError('invalid expected/tolerance')
                else:
                    answers = json.loads(attrs['data-accepted'])
                    if not isinstance(answers,list) or not answers or not all(isinstance(v,str) and v.strip() for v in answers): raise ValueError('accepted must be nonempty strings')
            except (KeyError,ValueError,TypeError): errors.append(f'{label} requires valid expected/tolerance or accepted answers')
        elif tag == 'kit-predict' or 'data-predict' in attrs:
            pid = attrs.get('data-question-id') or attrs.get('question-id')
            if pid:
                questions.append(pid)
            else:
                errors.append(f"{lesson.name}: predict missing data-question-id")
            label = f"{lesson.name}: predict {pid or 'unnamed'}"
            reveals = [n for n in children if 'data-reveal' in n['attrs']]
            if not reveals or not any(''.join(c['text'] for c in [r, *descendants(r)]).strip() for r in reveals):
                errors.append(f"{label} requires data-reveal with readable no-script content")

        elif tag == 'kit-island' or 'data-island' in attrs:
            iid = attrs.get('id') or ''
            label = f"{lesson.name}: island {iid}"
            fallbacks = [n for n in children if 'data-viz-fallback' in n['attrs']]
            if not fallbacks or not any(''.join(c['text'] for c in [f, *descendants(f)]).strip() for f in fallbacks) or any('hidden' in f['attrs'] for f in fallbacks):
                errors.append(f"{label} requires visible data-viz-fallback no-script content")
            if not any('data-island-host' in n['attrs'] for n in children):
                errors.append(f"{label} requires data-island-host")
            if not any(n['tag'] == 'script' and 'data-island-model' in n['attrs'] for n in children):
                errors.append(f"{label} requires script[data-island-model]")
            if not iid:
                errors.append(f"{label} requires an id")

        elif attrs.get('data-question-id'):
            questions.append(attrs['data-question-id'])

        if 'data-media' in attrs:
            label = f"{lesson.name}: media {attrs.get('id','')}"
            if not any('data-media-fallback' in n['attrs'] and n['text'].strip() for n in children): errors.append(f'{label} requires readable media fallback/transcript')
            for image in [n for n in children if n['tag']=='img']:
                if not image['attrs'].get('alt'): errors.append(f'{label} image needs alt')
            for medium in [n for n in children if n['tag'] in ('audio','video')]:
                if 'controls' not in medium['attrs']: errors.append(f'{label} requires native media controls')
            configs = [n for n in children if 'data-media-config' in n['attrs']]
            if configs:
                try:
                    config = json.loads(configs[0]['text'])
                    if not isinstance(config, dict): raise ValueError('media config must be object')
                    hotspots = config.get('hotspots',[])
                    if not isinstance(hotspots,list): raise ValueError('hotspots must be list')
                    used = set()
                    for h in hotspots:
                        if not isinstance(h,dict) or not isinstance(h.get('id'),str) or not h['id'] or h['id'] in used or not isinstance(h.get('label'), str) or not h['label'].strip() or any(not isinstance(h.get(k),(float,int)) or isinstance(h.get(k),bool) or not 0<=h[k]<=100 for k in ('x','y')): raise ValueError('invalid hotspot')
                        used.add(h['id'])
                except (ValueError,TypeError,KeyError): errors.append(f'{label} invalid hotspot config')
    if len(questions)!=len(set(questions)): errors.append(f'{lesson.name}: duplicate question ids')


def validate_pedagogy(lesson: Path, body: str, errors: list[str], warnings: list[str]) -> None:
    validate_open_components(lesson, body, errors)
    validate_answers_and_media(lesson, body, errors, warnings)
    validate_visualizations(lesson, body, errors)
    objective = data_value(body, "objective")
    evidence = data_value(body, "evidence")
    if not objective or not has_data_role(body, "objective"):
        errors.append(f"pedagogical check missing learning objective: {lesson.name}")
    if not evidence or not (has_data_role(body, "evidence") or 'class="question"' in body or 'data-kind=' in body or 'data-question-id=' in body):
        errors.append(f"pedagogical check missing evidence opportunity: {lesson.name}")

    cognitive = data_value(body, "cognitive-level")
    if cognitive is not None and cognitive not in COGNITIVE_LEVELS:
        errors.append(f"invalid data-cognitive-level in lesson: {lesson.name}")

    values: dict[str, str | None] = {}
    for name, allowed in CONDITIONAL_VALUES.items():
        value = data_value(body, name)
        values[name] = value
        if value not in allowed:
            errors.append(f"invalid or missing data-{name} in lesson: {lesson.name}")

    if values.get("retrieval") == "required" and not has_data_role(body, "retrieval"):
        errors.append(f"retrieval is required but missing: {lesson.name}")
    if values.get("feedback") == "required" and not has_data_role(body, "learner-feedback"):
        errors.append(f"learner feedback is required but missing: {lesson.name}")
    if values.get("answer-status") == "provided" and not (has_data_role(body, "answer-feedback") or "data-explain" in body or "data-why" in body or 'class="question"' in body):
        errors.append(f"answer feedback is provided but missing: {lesson.name}")
    if values.get("source-status") in {"verified", "unverified"} and not has_data_role(body, "sources"):
        errors.append(f"sources are declared but missing: {lesson.name}")
    if values.get("source-status") == "unverified":
        warnings.append(f"lesson contains unverified sources: {lesson.name}")

    # Deprecated markup warnings
    if 'class="code-block"' in body or 'class="code-language"' in body:
        warnings.append(f"{lesson.name}: legacy .code-block syntax is deprecated; use <pre><code class=\"language-...\">")
    if 'class="quiz"' in body:
        warnings.append(f"{lesson.name}: legacy .quiz syntax is deprecated; use <section class=\"question\" data-kind=\"...\">")

    # Structural checks: unique heading IDs and rail TOC fallback
    parser = ComponentParser()
    parser.feed(body)
    heading_ids = []
    for node in parser.nodes:
        if node["tag"] in ("h2", "h3"):
            hid = node["attrs"].get("id")
            if not hid:
                errors.append(f"{lesson.name}: {node['tag']} missing id attribute: '{node['text'].strip()}'")
            elif hid in heading_ids:
                errors.append(f"{lesson.name}: duplicate heading id '{hid}'")
            else:
                heading_ids.append(hid)

    rails = [n for n in parser.nodes if "kit-rail" in n["attrs"].get("class", "").split()]
    for rail in rails:
        rail_children = list(descendants(rail))
        tocs = [n for n in rail_children if "kit-toc" in n["attrs"].get("class", "").split()]
        if not tocs:
            errors.append(f"{lesson.name}: aside.kit-rail requires static TOC fallback <nav class=\"kit-toc\">")

    # Pedagogical check: interactive islands must provide a visual stage, not a bare text table
    visual_markers = (
        "<svg", "<canvas", "kit-island__stage", "svg-lab",
        "gc-block", "mb-cell", "io-byte", "al-node", "http-seg",
    )
    for node in parser.nodes:
        if node["tag"] == "kit-island" or "data-island" in node["attrs"]:
            iid = node["attrs"].get("id") or node["attrs"].get("data-island-name") or "unnamed"
            scripts = [
                n for n in descendants(node)
                if n["tag"] == "script" and "data-island-model" in n["attrs"]
            ]
            model_src = "\n".join(s.get("text", "") for s in scripts).lower()
            if ("<table" in model_src or "<tr" in model_src) and not any(m in model_src for m in visual_markers):
                warnings.append(
                    f"{lesson.name}: island '{iid}' renders a table without a spatial visual stage "
                    f"(<svg>/<canvas> or .kit-island__stage); add visual graphics so state changes are clear"
                )


def main() -> int:
    # Shared-validator output may contain non-ASCII record text; keep our own
    # streams UTF-8 so piped output stays decodable regardless of platform.
    try:
        for stream in (sys.stdout, sys.stderr):
            reconfigure = getattr(stream, "reconfigure", None)
            if callable(reconfigure):
                reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("course_dir")
    parser.add_argument("--strict", action="store_true", help="Treat warnings as errors")
    parser.add_argument("--pedagogical", action="store_true")
    parser.add_argument("--strict-schema", action="store_true")
    args = parser.parse_args()

    root = Path(args.course_dir).expanduser().resolve()
    errors: list[str] = []
    warnings: list[str] = []
    if not root.is_dir():
        print(f"ERROR: course directory does not exist: {root}")
        return 1
    for name in REQUIRED_DIRS:
        if not (root / name).is_dir():
            errors.append(f"missing directory: {name}/")
    for name in REQUIRED_FILES:
        if not (root / name).is_file():
            errors.append(f"missing file: {name}")

    state_document: dict = {}
    yaml_path = root / "course.yaml"
    if yaml_path.is_file():
        try:
            import yaml  # type: ignore
            state_document = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
        except Exception:
            state_document = {}
    chapters = course_layout.chapters_of_state(state_document)
    chapter_order = [chapter["label"] for chapter in chapters]

    validate_asset_package(root, errors)
    if yaml_path.is_file():
        text = yaml_path.read_text(encoding="utf-8", errors="replace")
        # A chaptered course may declare the diagnostic per chapter instead of at
        # the top level; requiring both would force a misleading course-wide status.
        chaptered_diagnostics = bool(chapters) and all(
            isinstance(chapter.get("diagnostic"), dict) for chapter in chapters
        )
        required_keys = [
            key for key in ("schema_version", "course_id", "title", "status", "phase", "current_lesson",
                            "learner", "diagnostic", "objectives", "review_queue", "last_feedback")
            if not (key == "diagnostic" and chaptered_diagnostics)
        ]
        for key in required_keys:
            if not re.search(rf"^{re.escape(key)}\s*:", text, re.M):
                errors.append(f"course.yaml missing top-level key: {key}")
    lesson_entries = course_layout.iter_lessons(root, chapter_order)
    lessons = [entry["path"] for entry in lesson_entries]
    numbers: list[int] = []
    numbers_by_chapter: dict[str, list[int]] = {}
    lesson_objectives: set[str] = set()
    objective_chapters: dict[str, str] = {}
    for entry, lesson in zip(lesson_entries, lessons):
        match = LESSON_RE.match(lesson.name)
        if not match:
            errors.append(f"invalid lesson filename: lessons/{entry['file']}")
        else:
            numbers.append(int(match.group(1)))
            numbers_by_chapter.setdefault(entry["chapter"] or "", []).append(int(match.group(1)))
        body = lesson.read_text(encoding="utf-8", errors="replace")
        objective = data_value(body, "objective")
        if objective:
            lesson_objectives.add(objective)
            objective_chapters.setdefault(objective, entry["chapter"] or "")
        if "data-visualization" not in body: validate_wiring(lesson, body, errors)
        if args.pedagogical:
            validate_pedagogy(lesson, body, errors, warnings)
        # A lesson usually pulls several files from one CDN (KaTeX ships its
        # stylesheet, core script and auto-render plugin separately). Report the
        # remote hosts once per lesson instead of once per link so real warnings
        # stay visible.
        external_hosts: list[str] = []
        for link in LINK_RE.findall(body):
            parsed = urlsplit(link)
            if parsed.scheme or link.startswith("#") or link.startswith("//"):
                if parsed.scheme in {"http", "https"} and parsed.netloc not in external_hosts:
                    external_hosts.append(parsed.netloc)
                continue
            target = (lesson.parent / parsed.path).resolve()
            try:
                target.relative_to(root)
            except ValueError:
                errors.append(f"link escapes course directory: {lesson.name} -> {link}")
                continue
            if parsed.path and not target.exists():
                errors.append(f"missing local link: {lesson.name} -> {link}")
        for host in external_hosts:
            warnings.append(f"external network dependency: {lesson.name} -> {host}")

    # Lesson numbers restart per chapter, so continuity is checked within each
    # chapter directory rather than across the whole package.
    for label, chapter_numbers in numbers_by_chapter.items():
        if sorted(chapter_numbers) != list(range(1, len(chapter_numbers) + 1)):
            scope = f"lessons/{label}/" if label else "lessons/"
            errors.append(f"lesson numbers are not continuous from 0001 in {scope}: {sorted(chapter_numbers)}")
    if yaml_path.is_file() and args.strict_schema:
        validate_yaml_schema(
            yaml_path, root, numbers, lesson_objectives, errors, warnings,
            chapters=chapters, numbers_by_chapter=numbers_by_chapter,
            objective_chapters=objective_chapters,
        )
    for warning in warnings:
        print(f"WARNING: {warning}")
    if errors:
        for error in errors:
            print(f"ERROR: {error}")
        return 1
    if args.strict and warnings:
        return 1
    print(f"OK: {root} ({len(lessons)} lesson(s))")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
