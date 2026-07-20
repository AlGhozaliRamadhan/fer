--[[
	FER Studio plugin entry point (Phase 2 — pull path).
	Load as a local plugin: all sibling ModuleScripts under the same folder
	plus this Script as init.server.lua / a Script named FER.
]]

local ProjectSettings = require(script.Parent.engine.ProjectSettings)
local Client = require(script.Parent.engine.Client)
local UI = require(script.Parent.UI)

-- `plugin` is injected by Studio for plugin scripts.
assert(plugin, "FER must run as a Studio plugin (plugin global missing)")

ProjectSettings.init(plugin)

-- Forward-declared handles so Client log/status can reach UI once created.
local uiHandles: any = nil

local function log(line: string)
	print("[FER] " .. line)
	if uiHandles then
		uiHandles.log(line)
	end
end

local function onStatus(connected: boolean, detail: string)
	if uiHandles then
		uiHandles.setStatus(connected, detail)
	end
end

local client = Client.new(log, onStatus)
uiHandles = UI.create(plugin, client)

log("init complete v" .. require(script.Parent.core.Config).PLUGIN_VERSION)
