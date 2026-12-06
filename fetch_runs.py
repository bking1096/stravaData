"""Fetch running workouts and their pace/HR/etc. streams from Strava."""

import argparse
import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from strava_client import BASE_DIR, get_activity_streams, list_activities

DATA_DIR = BASE_DIR / "data"
RUN_TYPES = {"Run", "TrailRun", "VirtualRun"}
EXCLUDED_SPORTS = {"WeightTraining", "Yoga", "Pilates", "RockClimbing"}


def format_pace_km(meters_per_sec: float) -> str:
    """Convert m/s to M:SS/km."""
    if not meters_per_sec or meters_per_sec <= 0:
        return "-"
    sec_per_km = 1000.0 / meters_per_sec
    mins = int(sec_per_km // 60)
    secs = int(round(sec_per_km % 60))
    if secs == 60:
        mins += 1
        secs = 0
    return f"{mins}:{secs:02d}/km"


def format_pace_mi(meters_per_sec: float) -> str:
    """Convert m/s to M:SS/mi."""
    if not meters_per_sec or meters_per_sec <= 0:
        return "-"
    sec_per_mi = 1609.344 / meters_per_sec
    mins = int(sec_per_mi // 60)
    secs = int(round(sec_per_mi % 60))
    if secs == 60:
        mins += 1
        secs = 0
    return f"{mins}:{secs:02d}/mi"


def format_duration(seconds: int) -> str:
    """Format seconds as H:MM:SS or MM:SS."""
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def is_run(activity: dict[str, Any]) -> bool:
    """Return True if the activity is a running workout."""
    sport = activity.get("sport_type") or activity.get("type")
    return sport in RUN_TYPES


def is_cardio(activity: dict[str, Any]) -> bool:
    """Return True if the activity is a cardio workout (excluding strength/climbing/yoga/pilates)."""
    sport = activity.get("sport_type") or activity.get("type")
    return bool(sport) and sport not in EXCLUDED_SPORTS


def fetch_activities(
    limit: Optional[int] = None,
    after_ts: Optional[int] = None,
    include_cardio: bool = False,
    per_page: int = 100,
    max_pages: int = 30,
) -> list[dict[str, Any]]:
    """Collect matching activities up to optional limit and `after_ts` cutoff."""
    matched: list[dict[str, Any]] = []
    predicate = is_cardio if include_cardio else is_run
    for page in range(1, max_pages + 1):
        activities = list_activities(page=page, per_page=per_page, after=after_ts)
        if not activities:
            break
        for act in activities:
            if predicate(act):
                matched.append(act)
                if limit is not None and len(matched) >= limit:
                    return matched
        if len(activities) < per_page:
            break
    return matched


def _merge_summary(summary_path: Path, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged_by_id: dict[int, dict[str, Any]] = {}
    if summary_path.exists():
        for existing in json.loads(summary_path.read_text(encoding="utf-8")):
            merged_by_id[existing["id"]] = existing
    for act in items:
        merged_by_id[act["id"]] = act
    merged = sorted(merged_by_id.values(), key=lambda a: a.get("start_date", ""), reverse=True)
    summary_path.write_text(json.dumps(merged, indent=2), encoding="utf-8")
    return merged


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch Strava workouts and streams.")
    parser.add_argument("--limit", type=int, default=None, help="Max number of activities to fetch (default: 5 unless --months/--days is set)")
    parser.add_argument("--months", type=float, default=None, help="Fetch activities from the last N months")
    parser.add_argument("--days", type=int, default=None, help="Fetch activities from the last N days")
    parser.add_argument("--include-cardio", action="store_true", help="Include all cardio sports (excluding WeightTraining/Yoga/Pilates/RockClimbing)")
    parser.add_argument("--stream-months", type=float, default=None, help="Only download streams for non-run cardio within the last N months")
    parser.add_argument("--force", action="store_true", help="Re-download streams even if cached locally")
    args = parser.parse_args()

    after_ts: Optional[int] = None
    if args.months is not None:
        days = int(round(args.months * 30.4375))
        after_ts = int((datetime.now(timezone.utc) - timedelta(days=days)).timestamp())
    elif args.days is not None:
        after_ts = int((datetime.now(timezone.utc) - timedelta(days=args.days)).timestamp())

    stream_cutoff_iso: Optional[str] = None
    if args.stream_months is not None:
        s_days = int(round(args.stream_months * 30.4375))
        stream_cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=s_days)).strftime("%Y-%m-%d")

    limit = args.limit
    if limit is None and after_ts is None:
        limit = 5

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    activities = fetch_activities(limit=limit, after_ts=after_ts, include_cardio=args.include_cardio)
    if not activities:
        print("No matching activities found.")
        return

    runs = [a for a in activities if is_run(a)]
    if runs:
        _merge_summary(DATA_DIR / "runs_summary.json", runs)
    if args.include_cardio:
        _merge_summary(DATA_DIR / "cardio_summary.json", activities)

    # Sort newest first for processing
    activities.sort(key=lambda a: a.get("start_date", ""), reverse=True)

    print(f"\nFound {len(activities)} matching workout(s) ({len(runs)} runs). Fetching streams...\n")
    downloaded = 0
    for idx, act in enumerate(activities, start=1):
        act_id = act["id"]
        stream_file = DATA_DIR / f"streams_{act_id}.json"
        act_date = act.get("start_date_local", "")[:10]

        # Skip downloading old non-run streams if --stream-months cutoff is set
        if not is_run(act) and stream_cutoff_iso and act_date < stream_cutoff_iso and not stream_file.exists():
            continue

        if stream_file.exists() and not args.force:
            streams = json.loads(stream_file.read_text(encoding="utf-8"))
        else:
            try:
                streams = get_activity_streams(act_id)
            except RuntimeError as exc:
                if "HTTP 429" in str(exc):
                    print(f"Rate limit hit after {downloaded} new stream downloads. Re-run later to resume (cached workouts are skipped).")
                    break
                if "HTTP 404" in str(exc):
                    streams = {}
                else:
                    raise
            stream_file.write_text(json.dumps(streams, indent=2), encoding="utf-8")
            downloaded += 1
            time.sleep(0.15)

        dist_km = act.get("distance", 0.0) / 1000.0
        moving_time = act.get("moving_time", 0)
        avg_speed = act.get("average_speed", 0.0)
        avg_hr = act.get("average_heartrate")
        max_hr = act.get("max_heartrate")
        hr_str = f"{avg_hr:.0f}/{max_hr:.0f} bpm" if avg_hr and max_hr else (f"{avg_hr:.0f} bpm" if avg_hr else "no HR")

        stream_summary = ", ".join(
            f"{k}({len(v.get('data', []))})" for k, v in streams.items() if isinstance(v, dict)
        )

        print(f"- {act.get('start_date_local', '')[:10]} | {act.get('name', 'Run')} (ID: {act_id})")
        print(
            f"  {dist_km:.2f} km | {format_duration(moving_time)} | "
            f"{format_pace_km(avg_speed)} ({format_pace_mi(avg_speed)}) | HR: {hr_str}"
        )
        print(f"  Streams: {stream_summary}")
        print(f"  Saved:   {stream_file}\n")


if __name__ == "__main__":
    main()
