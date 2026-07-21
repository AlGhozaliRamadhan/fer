--[[
	FER plugin constants — keep in sync with extension/src/protocol/messages.ts
	and docs/protocol-spec.md / docs/ignored-services.md.
]]

local Config = {}

Config.PLUGIN_VERSION = "0.1.0"
Config.PROTOCOL_VERSION = 1

Config.DEFAULT_PORT = 34873
Config.PORT_FALLBACK_RANGE = { 34873, 34874, 34875, 34876, 34877 }

Config.HANDSHAKE_TIMEOUT_MS = 2000
Config.MAX_BATCH_ITEMS = 200
Config.MAX_BATCH_BYTES = 256 * 1024
Config.MAX_INFLIGHT_BATCHES = 3
Config.BATCH_ACK_TIMEOUT_MS = 10_000

-- When root is DataModel, only these service Names are entered (ADR-0011).
Config.SERVICE_ALLOWLIST = {
	Workspace = true,
	ReplicatedFirst = true,
	ReplicatedStorage = true,
	ServerScriptService = true,
	ServerStorage = true,
	StarterGui = true,
	StarterPack = true,
	StarterPlayer = true,
	Lighting = true,
	SoundService = true,
	Teams = true,
	MaterialService = true,
	Chat = true,
}

-- Path excludes relative to DataModel (segment lists).
Config.PATH_EXCLUDES = {
	{ "Workspace", "Camera" },
}

-- Unrepresentable ClassNames (ADR-0012) — stub, do not exclude from walk.
Config.UNREPRESENTABLE_CLASSES = {
	Terrain = true,
	MeshPart = true,
	UnionOperation = true,
	NegateOperation = true,
	PartOperation = true,
}

-- Terrain: emit stub only, never walk children.
Config.SKIP_CHILDREN_CLASSES = {
	Terrain = true,
}

Config.SETTING_PROJECT_NAME = "fer.projectName"
-- Last placeId we successfully connected with (number as string in settings).
Config.SETTING_PLACE_ID = "fer.placeId"

return Config
