fer
---

FER pulls your existing Roblox game out of Studio and turns it into real
files you can track with git. It also pushes file changes back in. No
live sync, no continuous mirroring just explicit pull and push when
you want them.

What makes it different

    Existing tools that pull from Studio require you to export a place
    file first — save, export, then run the command. FER pulls straight
    from a live Studio session.

    Some tools keep Studio and files continuously in sync in both
    directions. FER doesn't. Pull and push are one-shot, explicit
    operations. After a push, the filesystem is authoritative until the
    next time you explicitly push.

    Other approaches fall back to binary formats for geometry they can't
    represent as text — lossless but not diffable. FER writes a sidecar
    JSON with an explicit stub instead. It's diffable and honest about
    the loss, at the cost of some fidelity for things like Terrain or
    MeshPart geometry.

    Existing tools do a lot more — live syncing, CI builds, sourcemaps,
    multi-project configs. FER does four things: init, pull, push,
    status. That's it.

v1 ships exactly four commands: `fer init`, `fer pull`, `fer push`, `fer
status`. Pull extracts the current Studio state into files. Push sends
local file changes back. Git handles history, branching, and diffing —
FER doesn't try to be a VCS.

Phase status is in adr/0013-implementation-phases.md.
Setup instructions are in docs/installation.md.