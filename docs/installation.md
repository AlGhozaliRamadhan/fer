Installation
============

FER has two parts: a Roblox Studio plugin and a VS Code extension. Not
shipped yet — this is for running from source during development.

Studio plugin

    1. Open Roblox Studio.
    2. Enable HTTP Requests and Script Injection permissions
       (File > Studio Settings > Security).
    3. Load plugin/src as a local plugin (Plugins folder or test via
       Plugin Management widget).

    See plugin/README.md for a detailed module map and verification
       checklist.

VS Code extension

    Requires Node >= 20.

        cd extension
        npm install
        npm run typecheck
        npm run build

    Then load the extension in VS Code from the extension/ folder
    (Run > Start Debugging or sideload via vsce package).

Mock bridge (plugin testing without the extension)

    The plugin can be tested standalone against a mock bridge server:

        node plugin/dev/mock-bridge.mjs --project my-game --port 34873

    See plugin/dev/README.md if present, or the mock-bridge source
    for flags.