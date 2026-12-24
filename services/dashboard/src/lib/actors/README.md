# Actors

The people of the 3D world. Nothing here knows about agents or offices, so any
three.js scene can use it.

- `rig.ts`: the 15-joint skeleton and the builds (height, legs, head size).
- `poses.ts`: what a body does (`idle`, `stroll`, `sit`, `type`, `meet`, `hammer`…).
- `crowd.ts`: draws everyone who wears one look in a single instanced call.
- `load.ts`: fetches a look from `/office3d/actors/<id>.bin`, once.
- `troupe.ts`: one per scene. `createPerformer()` gives a light group you place
  like any `Object3D`; `perform()` says what it does; call `troupe.update()`
  once per frame, right before rendering.

Far away, and for shadows, a lighter body is drawn.

## Adding or changing a look

Looks are code: `scripts/actors/looks.ts`, with clothes from `wardrobe.ts`.
Then, from `services/dashboard`:

    bun scripts/actors/build.ts <id>   # one look
    scripts/actors/all.sh              # all of them, about 30 seconds

That writes `static/office3d/actors/<id>.bin` and `cast.json`. Commit both. To
offer a look in the picker, add it to `office3d/skins/cast.ts`. Mark it
`reserved` if the world gives it out itself, as it does with `chief`. What an
agent wears when nobody picked anything is `agentSkinId` in `office3d/types.ts`.
