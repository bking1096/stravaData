"""Build compact web-ready JSON datasets for the GitHub Pages running dashboard."""

import json
from pathlib import Path
from typing import Any, Optional

BASE_DIR = Path(__file__).resolve().parent
RAW_DATA_DIR = BASE_DIR / "data"
WEB_DATA_DIR = BASE_DIR / "docs" / "data"
WEB_STREAMS_DIR = WEB_DATA_DIR / "streams"

MAX_STREAM_POINTS = 300


def _round_or_none(val: Optional[float], digits: int = 1) -> Optional[float]:
    return round(val, digits) if val is not None else None


def _minetti_multiplier(grade_pct: float) -> float:
    """Minetti energy-cost multiplier relative to flat running."""
    i = max(-0.35, min(0.35, grade_pct / 100.0))
    cost = 155.4 * (i ** 5) - 30.4 * (i ** 4) - 43.3 * (i ** 3) + 46.3 * (i ** 2) + 19.5 * i + 3.6
    return max(0.65, min(2.4, cost / 3.6))


def compute_stream_metrics(act: dict[str, Any], streams: dict[str, Any]) -> dict[str, Any]:
    """Compute Efficiency Factor, GAP EF, aerobic decoupling, cadence, and flat pace@HR."""
    vel = streams.get("velocity_smooth", {}).get("data", [])
    hr = streams.get("heartrate", {}).get("data", [])
    cad = streams.get("cadence", {}).get("data", [])
    grd = streams.get("grade_smooth", {}).get("data", [])

    ef: Optional[float] = None
    gap_ef: Optional[float] = None
    gap_speed: Optional[float] = None
    decoupling: Optional[float] = None
    avg_hr_stream: Optional[float] = None
    flat_pace_sec: Optional[float] = None

    if vel and hr:
        pairs = [(v, h) for v, h in zip(vel, hr) if v > 1.2 and h > 60]
        if len(pairs) >= 20:
            avg_v = sum(v for v, _ in pairs) / len(pairs)
            avg_h = sum(h for _, h in pairs) / len(pairs)
            avg_hr_stream = round(avg_h, 1)
            ef = round((avg_v * 60.0) / avg_h, 3)

            mid = len(pairs) // 2
            if mid >= 30:
                ef1 = (sum(v for v, _ in pairs[:mid]) / mid * 60.0) / (sum(h for _, h in pairs[:mid]) / mid)
                ef2 = (sum(v for v, _ in pairs[mid:]) / (len(pairs) - mid) * 60.0) / (
                    sum(h for _, h in pairs[mid:]) / (len(pairs) - mid)
                )
                if ef1 > 0:
                    decoupling = round(((ef1 - ef2) / ef1) * 100.0, 1)

        if grd and len(grd) == len(vel):
            gap_pts = [
                (v * _minetti_multiplier(g), h)
                for v, h, g in zip(vel, hr, grd)
                if v > 1.2 and h > 60
            ]
            if len(gap_pts) >= 20:
                avg_gap_v = sum(gv for gv, _ in gap_pts) / len(gap_pts)
                avg_gap_h = sum(h for _, h in gap_pts) / len(gap_pts)
                gap_speed = round(avg_gap_v, 3)
                gap_ef = round((avg_gap_v * 60.0) / avg_gap_h, 3)

            flat_pts = [v for v, h, g in zip(vel, hr, grd) if v > 1.5 and 145 <= h <= 160 and abs(g) <= 2.0]
            if len(flat_pts) >= 45:
                mean_flat_v = sum(flat_pts) / len(flat_pts)
                if mean_flat_v > 0:
                    flat_pace_sec = round(1000.0 / mean_flat_v, 1)

    avg_cad: Optional[float] = None
    if cad and vel:
        cad_vals = [c * 2 for c, v in zip(cad, vel) if v > 1.2 and c > 0]
        if cad_vals:
            avg_cad = round(sum(cad_vals) / len(cad_vals), 1)
    elif act.get("average_cadence"):
        avg_cad = round(float(act["average_cadence"]) * 2, 1)

    return {
        "avg_hr": avg_hr_stream or act.get("average_heartrate"),
        "avg_cadence": avg_cad,
        "ef": ef,
        "gap_ef": gap_ef,
        "gap_speed": gap_speed,
        "decoupling_pct": decoupling,
        "flat_pace_at_hr_sec": flat_pace_sec,
    }


def downsample_streams(streams: dict[str, Any], max_points: int = MAX_STREAM_POINTS) -> dict[str, Any]:
    """Downsample Strava streams to <= max_points for fast web rendering."""
    time_arr = streams.get("time", {}).get("data", [])
    n = len(time_arr)
    if n == 0:
        return {}

    step = max(1, (n + max_points - 1) // max_points)
    indices = list(range(0, n, step))
    if indices[-1] != n - 1:
        indices.append(n - 1)

    dist_arr = streams.get("distance", {}).get("data", [])
    vel_arr = streams.get("velocity_smooth", {}).get("data", [])
    hr_arr = streams.get("heartrate", {}).get("data", [])
    alt_arr = streams.get("altitude", {}).get("data", [])
    cad_arr = streams.get("cadence", {}).get("data", [])
    grd_arr = streams.get("grade_smooth", {}).get("data", [])
    gps_arr = streams.get("latlng", {}).get("data", [])

    out: dict[str, Any] = {
        "time": [time_arr[i] for i in indices],
    }

    if len(dist_arr) == n:
        out["distance_km"] = [round(dist_arr[i] / 1000.0, 3) for i in indices]
    if len(vel_arr) == n:
        out["pace_sec"] = [
            round(min(1800.0, max(120.0, 1000.0 / vel_arr[i])), 1) if vel_arr[i] > 0.6 else None
            for i in indices
        ]
    if len(hr_arr) == n:
        out["hr"] = [int(round(hr_arr[i])) for i in indices]
    if len(alt_arr) == n:
        out["altitude"] = [round(alt_arr[i], 1) for i in indices]
    if len(cad_arr) == n:
        out["cadence"] = [int(round(cad_arr[i] * 2)) if cad_arr[i] > 0 else 0 for i in indices]
    if len(grd_arr) == n:
        out["grade"] = [round(grd_arr[i], 1) for i in indices]
    if len(gps_arr) == n:
        out["latlng"] = [[round(gps_arr[i][0], 5), round(gps_arr[i][1], 5)] for i in indices]

    return out


def _build_dataset(raw_summary_path: Path, web_json_path: Path, include_run_metrics: bool) -> int:
    items_by_id: dict[int, dict[str, Any]] = {}
    if web_json_path.exists():
        for item in json.loads(web_json_path.read_text(encoding="utf-8")):
            items_by_id[item["id"]] = item

    if not raw_summary_path.exists():
        return 0

    raw_items = json.loads(raw_summary_path.read_text(encoding="utf-8"))
    written_streams = 0

    for act in raw_items:
        rid = act["id"]
        raw_stream_path = RAW_DATA_DIR / f"streams_{rid}.json"
        web_stream_path = WEB_STREAMS_DIR / f"{rid}.json"

        streams: dict[str, Any] = {}
        if raw_stream_path.exists():
            streams = json.loads(raw_stream_path.read_text(encoding="utf-8"))
            if not web_stream_path.exists():
                compact_streams = downsample_streams(streams)
                web_stream_path.write_text(
                    json.dumps(compact_streams, separators=(",", ":")),
                    encoding="utf-8",
                )
                written_streams += 1

        if include_run_metrics and streams:
            metrics = compute_stream_metrics(act, streams)
        else:
            metrics = {
                "avg_hr": act.get("average_heartrate"),
                "avg_cadence": round(float(act["average_cadence"]) * 2, 1) if act.get("average_cadence") else None,
                "ef": None,
                "gap_ef": None,
                "gap_speed": None,
                "decoupling_pct": None,
                "flat_pace_at_hr_sec": None,
            }

        entry: dict[str, Any] = {
            "id": rid,
            "name": act.get("name", "Workout"),
            "date": act.get("start_date_local", "")[:10],
            "start_date_local": act.get("start_date_local", ""),
            "sport_type": act.get("sport_type") or act.get("type") or "Run",
            "distance_km": round(act.get("distance", 0.0) / 1000.0, 2),
            "moving_time_s": int(act.get("moving_time", 0)),
            "elapsed_time_s": int(act.get("elapsed_time", 0)),
            "elevation_m": round(act.get("total_elevation_gain", 0.0), 1),
            "avg_speed": round(act.get("average_speed", 0.0), 3),
            "avg_hr": _round_or_none(metrics["avg_hr"], 1),
            "max_hr": int(round(act["max_heartrate"])) if act.get("max_heartrate") else None,
            "has_streams": web_stream_path.exists(),
            "has_gps": bool(streams.get("latlng", {}).get("data")) or (
                items_by_id.get(rid, {}).get("has_gps", False)
            ),
        }

        if include_run_metrics:
            entry.update(
                {
                    "gap_speed": metrics["gap_speed"],
                    "avg_cadence": metrics["avg_cadence"],
                    "ef": metrics["ef"],
                    "gap_ef": metrics["gap_ef"],
                    "decoupling_pct": metrics["decoupling_pct"],
                    "flat_pace_at_hr_sec": metrics["flat_pace_at_hr_sec"],
                }
            )

        items_by_id[rid] = entry

    all_items = sorted(items_by_id.values(), key=lambda r: r.get("start_date_local", ""), reverse=True)
    web_json_path.write_text(json.dumps(all_items, separators=(",", ":")), encoding="utf-8")
    print(f"Built {web_json_path.relative_to(BASE_DIR)} ({len(all_items)} items, {written_streams} new streams).")
    return written_streams


def build() -> None:
    WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)
    WEB_STREAMS_DIR.mkdir(parents=True, exist_ok=True)

    _build_dataset(RAW_DATA_DIR / "runs_summary.json", WEB_DATA_DIR / "runs.json", include_run_metrics=True)
    if (RAW_DATA_DIR / "cardio_summary.json").exists():
        _build_dataset(RAW_DATA_DIR / "cardio_summary.json", WEB_DATA_DIR / "cardio.json", include_run_metrics=False)


if __name__ == "__main__":
    build()

