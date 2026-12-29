"""Fetch Gigabite (FTC 20681) matches from FIRST's official FTC Events API
and write them to gigabite-tracker/data.json for the tracker page.

Needs FTC_API_USER and FTC_API_KEY (from ftc-events.firstinspires.org/services/API).
"""
import base64, datetime, json, os, sys, urllib.error, urllib.request

TEAM = 20681
OUT = os.path.join(os.path.dirname(__file__), "..", "..", "gigabite-tracker", "data.json")

user, key = os.environ.get("FTC_API_USER"), os.environ.get("FTC_API_KEY")
missing = [n for n, v in (("FTC_API_USER", user), ("FTC_API_KEY", key)) if not v]
if missing:
    # Fail the run (not skip) so a missing secret shows up as a red X in Actions.
    print(f"::error::Missing secret(s): {', '.join(missing)}. Add them under "
          "Settings > Secrets and variables > Actions > Repository secrets. "
          "Get a key at https://ftc-events.firstinspires.org/services/API")
    sys.exit(1)
AUTH = "Basic " + base64.b64encode(f"{user}:{key}".encode()).decode()


def api(path):
    req = urllib.request.Request(
        "https://ftc-api.firstinspires.org/v2.0/" + path,
        headers={"Authorization": AUTH, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
            return json.loads(body) if body.strip() else {}
    except urllib.error.HTTPError as e:
        if e.code == 401:
            sys.exit("FIRST API rejected the username/key (401). Check the FTC_API_USER and FTC_API_KEY secrets.")
        print(f"  {path}: HTTP {e.code}")
        return {}


def season_now():
    d = datetime.date.today()
    return d.year if d.month >= 9 else d.year - 1


LEVELS = {"qual": "Quals", "playoff": "DoubleElim"}


def key_of(m):
    return (m.get("series") or 0, m.get("matchNumber") or 0)


def alliance(station):
    return "Red" if str(station).lower().startswith("red") else "Blue"


def event_matches(season, code):
    out = []
    for lvl, name in LEVELS.items():
        sched = api(f"{season}/schedule/{code}?tournamentLevel={lvl}&teamNumber={TEAM}").get("schedule") or []
        results = {key_of(m): m for m in (api(f"{season}/matches/{code}?tournamentLevel={lvl}&teamNumber={TEAM}").get("matches") or [])}
        seen = set()
        for m in sched + [r for k, r in results.items()]:
            k = key_of(m)
            if k in seen:
                continue
            seen.add(k)
            r = results.get(k)
            teams = [{"teamNumber": t["teamNumber"], "alliance": alliance(t.get("station"))}
                     for t in (m.get("teams") or (r or {}).get("teams") or []) if t.get("teamNumber")]
            played = bool(r and r.get("scoreRedFinal") is not None and (r.get("postResultTime") or r.get("actualStartTime")))
            out.append({
                "tournamentLevel": name,
                "series": m.get("series") or 0,
                "matchNum": m.get("matchNumber") or 0,
                "description": m.get("description"),
                "scheduledStartTime": m.get("startTime"),
                "hasBeenPlayed": played,
                "teams": teams,
                "scores": {"red": {"totalPoints": r["scoreRedFinal"]},
                           "blue": {"totalPoints": r["scoreBlueFinal"]}} if played else None,
            })
    return out


def team_names(season, code):
    names, page = {}, 1
    while True:
        j = api(f"{season}/teams?eventCode={code}&page={page}")
        for t in j.get("teams") or []:
            names[str(t["teamNumber"])] = t.get("nameShort") or t.get("nameFull") or ""
        if page >= (j.get("pageTotal") or 1):
            return names
        page += 1


def main():
    season = season_now()
    evs = api(f"{season}/events?teamNumber={TEAM}").get("events") or []
    data = {"season": season, "events": [], "names": {}}
    for e in evs:
        code = e["code"]
        print(f"{code}: {e.get('name')}")
        data["events"].append({
            "code": code,
            "name": e.get("name") or code,
            "start": (e.get("dateStart") or "")[:10],
            "matches": event_matches(season, code),
        })
        data["names"].update(team_names(season, code))
    data["names"][str(TEAM)] = "Gigabite"

    old = None
    if os.path.exists(OUT):
        with open(OUT) as f:
            old = json.load(f)
            old.pop("updated", None)
    if old == data:
        print("No changes.")
        return
    data["updated"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    with open(OUT, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print("Wrote", OUT)


main()
