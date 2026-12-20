# Campus preview assets — sources, licences, sizes

Everything here is free and committed on purpose, so `/campus` never depends
on a third-party host at runtime. Nothing is from the owner's reference
screenshot, and no asset of unknown origin is used. The active model group is 4,650,204 B, excluding textures and the archived
model. Assets load lazily only on `/campus`, behind a loading screen that
lifts when the first complete frame is ready.

The three `director/*.webp` stand-ins are captures from the actual Director room,
at the entry, approach and seated camera points using the existing licensed model.
They contain no account or live data and are only loaded when WebGL is unavailable.

## People — Ara 3D Gen (MIT tool), MakeHuman data (CC0)

The same cast as the Virtual Office (`docs/models.md` there): rigged,
fully clothed, photo-based skin/hair/suit textures. The shipped files were
8.2–10.7 MB each with 12 clips; the phone twins were 5.8–7.5 MB and had no
walk clip. Neither was rejected as-is — each was re-optimised with
gltf-transform for this scene: only `Idle`, `Walk` and `Talk with gestures`
kept, phone/hat primitives and unwired morph targets dropped, geometry
simplified (error 0.001), textures resized to 768 px WebP, quantised and
meshopt-compressed.

| File | Source character | Before | Committed | Triangles |
|---|---|---|---|---|
| `models/man-suit.glb` | Ara preset "The Corporate High-Flier" | 9.0 MB | 1,040,204 B | 33,785 |
| `models/woman-suit.glb` | Ara custom, full trouser suit, navy | 8.2 MB | 1,003,012 B | 32,804 |
| `models/man-elder.glb` | Ara preset "Elder", hat removed | 10.7 MB | 1,054,400 B | 30,190 |

The suited visitor keeps the original male model. Generic staff use the
female models, with a new receptionist shape and hair, not a recolor of the
visitor. An assigned advisor whose visual presentation is unverified gets
a neutral guide symbol instead of inferring appearance from their name.

| New file | Source | Committed |
|---|---|---|
| `models/campus-receptionist.glb` | Ara 3D Gen 0.29.1, synthetic custom MakeHuman character; hairstyle from Elvaerwyn's CC0 hair pack | 1,155,068 B |

The receptionist's rig and three existing animation roles are preserved.
The new asset is compressed to 768 px WebP and uses meshopt. The older
`man-elder.glb` is reused as a generic male stand-in only in the separate Director room,
loaded from the same origin after the room's first render. It is not a likeness of the doctor
and does not use any external AI or media service. The earlier casual visitor
(1,159,016 B puffer jacket) was removed in the v5 repair round. Checked and not used: the Ara businesswoman
(skirt suit, bare legs at phone size), the unclothed vsim base meshes, and
Mixamo (account wall). No free hijab-wearing rigged model exists in these
sources — the same limitation recorded for the Virtual Office.

## Furniture — Poly Haven (CC0), 1K glTF, same optimisation

Textures 512–768 px WebP, quantised, meshopt; heavy pieces simplified.

| File | Poly Haven asset | Author | Committed | Triangles |
|---|---|---|---|---|
| `models/sofa.glb` | sofa_03 | Fran Calvente | 277,200 B | 8,004 |
| `models/armchair.glb` | modern_arm_chair_01 | Vibrant Nordic | 143,288 B | 6,239 |
| `models/lounge.glb` | mid_century_lounge_chair | Kuutti Siitonen | 131,240 B | 6,148 |
| `models/chair.glb` | GreenChair_01 | Kirill Sannikov | 125,752 B | 4,213 |
| `models/chandelier.glb` | Chandelier_03 | Kirill Sannikov | 223,452 B | 13,546 |
| `models/coffee-table.glb` | modern_coffee_table_01 | Amin | 78,984 B | 4,504 |
| `models/plant.glb` | potted_plant_01 | Rico Cilliers | 422,932 B | 21,035 (from 96,030) |
| `models/pendant.glb` | modern_ceiling_lamp_01 | James Ray Cock | 49,072 B | 4,332 |

Kenney's CC0 furniture kit was checked and rejected for this building: it is
deliberately low-poly toy furniture, which is the look the owner refused.

## Materials — Poly Haven scanned PBR (CC0), 1K, WebP

| File | Poly Haven asset | Author | Note |
|---|---|---|---|
| `tex/marble.webp` + normal | marble_01 | Rob Tuytel | ivory stone floor, lightly desaturated |
| `tex/parquet.webp` + normal | herringbone_parquet | Sergej Majboroda / Jenelle van Heerden | room floors |
| `tex/walnut.webp` + normal | american_walnut_veneer | Jenelle van Heerden | grey scan warmed to walnut |
| `tex/leather.webp` + normal | brown_leather | Rob Tuytel | desk insets |
| `tex/velvet-navy.webp` | velour_velvet | colormass / Rico Cilliers | magenta pile dyed navy |
| `tex/carpet-navy.webp` | dirty_carpet | Rohit Seervi | pile dyed navy |

`tex/rug-*.webp` are generated for this project (woven-look rugs with
borders and medallions). Signage, screens, plaster, slats and wall art are
drawn on canvas in `campus-scene.ts`; screens are labelled preview and
carry no chart or numbers.

## Garden photograph — Poly Haven (CC0)

`tex/garden.webp` and `tex/garden-night.webp` are a crop of the tonemapped
JPG of Poly Haven's "Ninomaru Teien" HDRI by Greg Zaal (CC0 1.0, a real
Japanese garden photographed in 2018), tree band only, lightly softened;
the night copy is the same crop darkened and cooled. Each window shows a
different crop, and the facade copy sits far behind a real stone terrace,
balustrade, lawn and planted urns, so the depth is geometry. The painted
garden board of the earlier rounds is gone. Counters, library, desks, staircase, columns,
coffered ceiling and windows are architectural geometry built for this
building, because no free asset matches its plan or its colliders.

## Motion capture — CMU Graphics Lab

The captured animation clips baked into the character GLBs (`Idle`, `Walk`,
`Talk with gestures`, retargeted by Ara 3D Gen) come from the CMU Graphics
Lab Motion Capture Database (mocap.cs.cmu.edu). The data used in this
project was obtained from mocap.cs.cmu.edu; the database was created with
funding from NSF EIA-0196217. CMU's terms: free to use, including in
commercial products, but the data may not be resold on its own. Nothing
here resells or redistributes the motion data separately; the clips exist
only inside this building's characters. This note was missing in the
earlier rounds and the independent audit was right to flag it.

Licences: CC0 1.0 (Poly Haven, MakeHuman data) — commercial use and
redistribution allowed, attribution not required and given here anyway.
Ara 3D Gen itself is MIT; only its CC0 character output and the CMU clips
above are committed.
