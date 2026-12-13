"""Рассчитать подходы ДТС к метро по публичным данным районов и локальному PBF OSM."""
import argparse
import hashlib
import heapq
import json
import math
from collections import defaultdict
from itertools import pairwise
from pathlib import Path

import shapely as geo
from pyproj import Transformer
from shapely.geometry import LineString, Point, mapping, shape

ROOT = Path(__file__).resolve().parents[3]
LAYERS = ROOT / "districts" / "layers"
METRO = "Московский метрополитен"
WALK = {"footway", "path", "steps", "pedestrian", "living_street", "residential", "service",
        "unclassified", "track"}
FOOT = {"yes", "designated", "permissive", "official"}
TO_M = Transformer.from_crs(4326, 32637, always_xy=True).transform
TO_LL = Transformer.from_crs(32637, 4326, always_xy=True).transform
SNAP_M = 15


def project(geometry):
    return geo.transform(shape(geometry), TO_M, interleaved=False)


def read_features(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if data["type"] != "FeatureCollection" or not isinstance(data["features"], list):
        raise ValueError(f"Некорректный GeoJSON {path}")
    return data["features"]


def source_data():
    districts, paths, doors = {}, {}, []
    for path in sorted(LAYERS.glob("*/boundary.geojson")):
        folder = path.parent
        boundary, = read_features(path)
        district = boundary["properties"]["district"]
        districts[folder.name] = (district, project(boundary["geometry"]))
        for f in read_features(folder / "paths.geojson"):
            p = f["properties"]
            if p["object_type_name"] != "Пешеходная дорожка" or p["parent_type_id"] != 38:
                continue
            if p["district"] != district or p["id"] in paths or p["source"] != "dts":
                raise ValueError(f"Проверьте принадлежность {p['id']}")
            polygon = project(f["geometry"]).buffer(0)
            if polygon.is_empty:
                raise ValueError(f"Пустой контур {p['id']}")
            paths[p["id"]] = (folder.name, polygon)
        for f in read_features(folder / "entrances.geojson"):
            doors.append(project(f["geometry"]))
    if len(districts) != 16 or not doors or not paths:
        raise ValueError("Неполный комплект районов, дорожек или подъездов")
    return districts, paths, doors


def closed(tags):
    access = tags.get("foot", tags.get("access"))
    return (access not in (None, "destination", *FOOT)
            or tags.get("locked") == "yes"
            or tags.get("barrier") in {"wall", "fence", "retaining_wall", "block", "hedge"}
            or tags.get("construction") not in (None, "no"))


def walkable(tags, at_gate=False):
    kind = tags.get("highway")
    return (kind in WALK or (kind == "cycleway" and tags.get("foot") in FOOT)) and not (
        closed(tags) or tags.get("area") == "yes"
        or (tags.get("indoor") == "yes" and not at_gate)
        or tags.get("service") == "drive-through" or tags.get("sidewalk") == "separate"
    )


def surface(tags):
    return (tags.get("layer", "0") == "0" and tags.get("bridge", "no") == "no"
            and tags.get("tunnel", "no") == "no" and tags.get("location") != "underground")


def osm_nodes(pbf, outline, limit):
    import osmium as osm

    entries, stations, blocked, buildings = {}, {}, set(), set()
    nodes = osm.FileProcessor(str(pbf), osm.osm.NODE).with_filter(
        osm.filter.KeyFilter("entrance", "railway", "access", "foot", "barrier", "locked"))
    for n in nodes:
        tags = n.tags
        if closed(tags):
            blocked.add(n.id)
            continue
        if tags.get("network") == METRO:
            if tags.get("railway") == "station" and tags.get("station") == "subway":
                stations[n.id] = tags["name"]
            if tags.get("railway") == "subway_entrance":
                point = Point(*TO_M(n.location.lon, n.location.lat))
                if outline.distance(point) <= limit + SNAP_M:
                    entries[n.id] = (tags.get("ref", ""), tags.get("entrance"), point)
        elif tags.get("entrance") in {"staircase", "yes", "main"} and "railway" not in tags:
            buildings.add(n.id)

    # Связь со станцией устанавливает stop_area, а не ближайший центр станции.
    stops = defaultdict(dict)
    areas = osm.FileProcessor(str(pbf), osm.osm.RELATION).with_filter(
        osm.filter.TagFilter(("public_transport", "stop_area")))
    for area in areas:
        ids = {m.ref for m in area.members if m.type == "n"}
        for station in ids.intersection(stations):
            for entry in ids.intersection(entries):
                stops[stations[station]][entry] = entries[entry]
    if not stops:
        raise ValueError("В PBF нет входов станций Московского метрополитена")
    return entries, stops, blocked, buildings


def network(pbf, outline, limit):
    import osmium as osm

    entries, stops, blocked, buildings = osm_nodes(pbf, outline, limit)
    x0, y0, x1, y1 = geo.transform(outline.buffer(limit + 250), TO_LL, interleaved=False).bounds
    forward, reverse = defaultdict(dict), defaultdict(dict)
    coords, ground, on_foot, walls, facades = {}, set(), set(), [], []
    ways = osm.FileProcessor(str(pbf)).with_locations().with_filter(
        osm.filter.EntityFilter(osm.osm.WAY)).with_filter(osm.filter.KeyFilter("highway", "barrier", "building"))
    for way in ways:
        if len(way.nodes) < 2:
            continue
        first = way.nodes[0]
        if not first.location.valid() or not (x0 <= first.lon <= x1 and y0 <= first.lat <= y1):
            continue
        t = dict(way.tags)
        hard_barrier = (t.get("barrier") in {"fence", "wall", "retaining_wall", "hedge"}
                        or t.get("highway") in {"motorway", "trunk", "primary", "secondary", "tertiary"}
                        or "building" in t)
        if hard_barrier and surface(t):
            points = [TO_M(n.lon, n.lat) for n in way.nodes if n.location.valid()]
            if len(points) > 1:
                (facades if "building" in t else walls).append(LineString(points))
        indoor = t.get("indoor") == "yes"
        if not walkable(t, indoor and any(n.ref in entries for n in way.nodes)):
            continue
        at_ground = surface(t) and not indoor
        one_way = t.get("oneway:foot", t.get("foot:oneway", t.get("oneway") if indoor else None))
        for a, b in pairwise(way.nodes):
            u, v = a.ref, b.ref
            if u in blocked or v in blocked or not a.location.valid() or not b.location.valid():
                continue
            if u not in coords:
                coords[u] = TO_M(a.lon, a.lat)
            if v not in coords:
                coords[v] = TO_M(b.lon, b.lat)
            length = math.dist(coords[u], coords[v])
            if not length:
                continue
            if one_way != "-1" and t.get("foot:forward") != "no":
                forward[u][v] = reverse[v][u] = length
            if one_way not in ("yes", "1", "true") and t.get("foot:backward") != "no":
                forward[v][u] = reverse[u][v] = length
            if at_ground:
                ground.add(tuple(sorted((u, v))))
                if t["highway"] in {"footway", "path", "pedestrian", "steps", "cycleway"}:
                    on_foot.add(tuple(sorted((u, v))))
    obstacles = geo.STRtree(walls), geo.STRtree(facades)
    return entries, stops, buildings, forward, reverse, coords, ground, on_foot, obstacles


def origins(doors, buildings, coords, ground, obstacles, outline, forward, reverse, on_foot):
    """Только короткая привязка подъезда. Метро и пересечения соединяются строго по ID узла."""
    walls, facades = obstacles
    edges = sorted(ground)
    tree = geo.STRtree(geo.linestrings([[coords[a], coords[b]] for a, b in edges]))
    splits = defaultdict(dict)
    starts = []
    for door in doors:
        nearby = tree.query(door, predicate="dwithin", distance=SNAP_M)
        for d, j in sorted((door.distance(tree.geometries[j]), j) for j in nearby):
            edge = tree.geometries[j]
            offset = edge.project(door)
            point = edge.interpolate(offset)
            if d > 0.01:
                line = LineString((door, point))
                if len(walls.query(line, predicate="crosses")):
                    continue
                # Допуск на несовпадение фасада и реестровых координат подъезда.
                if d > 3 and len(facades.query(LineString((line.interpolate(3), point)), predicate="crosses")):
                    continue
            u, v = edges[j]
            if offset < 0.01 or edge.length - offset < 0.01:
                node = u if offset < 0.01 else v
            else:
                node = splits[u, v].setdefault(offset, -len(starts) - 1)
                coords[node] = point.coords[0]
            starts.append((node, d))
            break
    # Делим ребро в проекциях подъездов. Направление движения и длина сохраняются.
    for (u, v), cuts in splits.items():
        chain = [u] + [cuts[x] for x in sorted(cuts)] + [v]
        for a, b, order in [(u, v, chain), (v, u, chain[::-1])]:
            if b not in forward[a]:
                continue
            del forward[a][b], reverse[b][a]
            for i, j in pairwise(order):
                forward[i][j] = reverse[j][i] = math.dist(coords[i], coords[j])
        if (u, v) in on_foot:
            on_foot.remove((u, v))
            on_foot.update(tuple(sorted(pair)) for pair in pairwise(chain))
    registered = len(starts)
    # Дополняем реестр только фактическими входами на графе без близкого дубля.
    registry = geo.STRtree(doors)
    for node in sorted({i for pair in ground for i in pair if i in buildings}):
        p = Point(coords[node])
        if outline.covers(p) and not len(registry.query(p, predicate="dwithin", distance=12)):
            starts.append((node, 0))
    return starts, registered


def routes(graph, gates, limit, terminals=()):
    """Дейкстра сразу от всех дверей одной станции. Для движения к ней граф обратный."""
    distances = dict.fromkeys(gates, 0.0)
    queue = [(0.0, gate) for gate in sorted(gates)]
    parent = {}
    while queue:
        distance, u = heapq.heappop(queue)
        if distance != distances[u]:
            continue
        for v, weight in graph.get(u, {}).items():
            candidate = distance + weight
            if v not in terminals and candidate <= limit and candidate < distances.get(v, math.inf):
                parent[v] = u
                distances[v] = candidate
                heapq.heappush(queue, (candidate, v))
    return distances, parent


def journeys(stops, starts, forward, reverse, limit):
    terminals = {n for gates in stops.values() for n in gates}
    for station, doors in sorted(stops.items()):
        for direction, graph, skip in [("to", reverse, "exit"), ("from", forward, "entrance")]:
            gates = {n for n, (_, kind, _) in doors.items() if kind != skip and graph.get(n)}
            distances, parent = routes(graph, gates, limit, terminals)
            for origin, (start, offset) in enumerate(starts):
                if distances.get(start, math.inf) + offset > limit or start not in parent:
                    continue
                path = [start]
                while path[-1] in parent:
                    path.append(parent[path[-1]])
                yield origin, station, direction, path

def masked_paths(paths, districts):
    """Исключаем ОДХ, парки и площадки только из выделения ДТС, не из транзитного пути."""
    parks = Path(__file__).parent / "dts-preview" / "parks-osm.geojson"
    masks = [project(f["geometry"]).buffer(0) for f in read_features(parks)]
    for slug in districts:
        for kind in ("odh", "dp", "sp"):
            masks.extend(project(f["geometry"]).buffer(0)
                         for f in read_features(LAYERS / slug / f"{kind}.geojson"))
    tree = geo.STRtree(masks)
    selected = {}
    for key, (slug, area) in paths.items():
        area = area.intersection(districts[slug][1])
        indexes = tree.query(area, predicate="intersects")
        if len(indexes):
            area = area.difference(geo.union_all(tree.geometries[indexes]))
        if area.area > 0:
            selected[key] = area
    return selected


def sections(path, coords, on_foot):
    """Наземные пешеходные участки. Проезд или тоннель может соединять их только в маршруте."""
    run = []
    for u, v in pairwise(path):
        if tuple(sorted((u, v))) in on_foot:
            if not run:
                run.append(coords[u])
            run.append(coords[v])
        elif run:
            yield LineString(run)
            run = []
    if run:
        yield LineString(run)


def matches(run, area):
    # Ширина длинного прямоугольника приблизительно равна 2S/P.
    # Одного поперечного пересечения узкой тропинки недостаточно.
    min_length = max(4.0, 1.8 * 2 * area.area / area.length)
    for line in geo.get_parts(run.intersection(area)):
        if line.geom_type == "LineString" and line.length >= min_length:
            yield line


def find_paths(areas, trips, coords, on_foot):
    tree = geo.STRtree(list(areas.values()))
    keys = list(areas)
    found = defaultdict(dict)
    cache = {}
    for origin, name, direction, path in trips:
        path = tuple(path)
        if path not in cache:
            parts = []
            for run in sections(path, coords, on_foot):
                for i in tree.query(run, predicate="intersects"):
                    key = keys[i]
                    for line in matches(run, areas[key]):
                        parts.append((key, line))
            cache[path] = parts
        for key, line in cache[path]:
            item = found[key].setdefault((name, direction, path[-1]),
                                         {"origins": set(), "parts": set(), "longest": 0})
            item["origins"].add(origin)
            item["parts"].add(line)
            if line.length > item["longest"]:
                item.update(longest=line.length, witness=path)
    return found


def to_wgs(line):
    return [[round(x, 7), round(y, 7)] for x, y in geo.transform(
        line, TO_LL, interleaved=False).coords]


def serialize(key, groups, coords, entries):
    # Отдельная линия для каждой реально подтверждённой связки, чтобы фильтр по
    # станции не закрашивал соседние ветви того же контура.
    branches, evidence, origins, indices = [], [], set(), {}
    for (name, direction, gate), item in sorted(groups.items()):
        origins.update(item["origins"])
        witness = LineString([coords[n] for n in item["witness"]])
        parts = geo.line_merge(geo.union_all(sorted(item["parts"], key=lambda line: line.wkb)))
        lines = []
        for line in geo.get_parts(parts):
            signature = line.normalize().wkb
            if signature not in indices:
                indices[signature] = len(branches)
                branches.append(to_wgs(line))
            lines.append(indices[signature])
        evidence.append(dict(station=name, direction=direction, gate=gate, number=entries[gate][0],
                             origins=len(item["origins"]), lines=lines,
                             route=to_wgs(witness)))
    return {"type": "Feature", "id": f"metro-dts-{key}",
            "geometry": {"type": "MultiLineString", "coordinates": branches},
            "properties": {"pathId": str(key), "origins": len(origins), "links": evidence}}


def save_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                    + "\n", encoding="utf-8", newline="\n")


def build(pbf, limit, destination):
    import osmium as osm

    districts, paths, doors = source_data()
    outline = geo.union_all([a[1] for a in districts.values()])
    geo.prepare(outline)
    entries, stops, buildings, fwd, rev, coords, ground, walk, obstacles = network(pbf, outline, limit)
    starts, registered = origins(doors, buildings, coords, ground, obstacles, outline, fwd, rev, walk)
    trips = list(journeys(stops, starts, fwd, rev, limit))
    used = {path[-1] for _, _, _, path in trips}
    print(f"Привязано подъездов {registered}/{len(doors)}, дополнительных входов {len(starts)-registered}, "
          f"маршрутов {len(trips)}, входов метро в маршрутах {len(used)}")
    areas = masked_paths(paths, districts)
    found = find_paths(areas, trips, coords, walk)
    if not found:
        raise ValueError("Нет подтверждённых подходов. Проверьте географию и полноту PBF")
    grouped = defaultdict(list)
    for key, values in sorted(found.items()):
        grouped[paths[key][0]].append(serialize(key, values, coords, entries))

    header = osm.io.Reader(str(pbf)).header()
    meta = dict(limitM=limit, osmTimestamp=header.get("osmosis_replication_timestamp"),
                attribution="© OpenStreetMap contributors · ODbL", license="https://www.openstreetmap.org/copyright")
    doors_used = {gate for values in found.values() for _, _, gate in values}
    stats = dict(**meta, pbfSha256=hashlib.sha256(pbf.read_bytes()).hexdigest(),
                 inputPaths=len(paths), inputEntrances=len(doors), matchedEntrances=registered,
                 extraEntrances=len(starts)-registered, routedOrigins=len({t[0] for t in trips}),
                 journeys=len(trips), total=len(found), districts={}, stations={})
    destination.mkdir(exist_ok=True, parents=True)
    for slug, (district, _) in districts.items():
        features = grouped[slug]
        data = dict(type="FeatureCollection", district=district, features=features, **meta)
        save_json(destination / (slug + ".geojson"), data)
        stats["districts"][slug] = dict(district=district, count=len(features))
        print(district, len(features))
    for station, gates in sorted(stops.items()):
        count = sum(any(name == station for name, _, _ in values) for values in found.values())
        stats["stations"][station] = dict(paths=count, gates=[
            dict(id=n, number=gate[0], kind=gate[1], coordinates=list(TO_LL(*gate[2].coords[0])),
                 connected=bool(fwd.get(n) or rev.get(n)), routed=n in used, matched=n in doors_used)
            for n, gate in sorted(gates.items())])
    stats["unassignedGates"] = sorted(set(entries).difference(*stops.values()))
    save_json(destination / "summary.json", stats)
    print(f"Итого {len(found)}, узлов входа/выхода {len(doors_used)}")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--limit", type=int, default=2000, help="Длина пути от подъезда в метрах")
    cli.add_argument("--out", type=Path, default=ROOT / "districts" / "metro-dts")
    args = cli.parse_args()
    if args.limit <= 0:
        cli.error("--limit должен быть положительным")
    build(args.pbf, args.limit, args.out)
