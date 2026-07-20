--[[
	Persist projectName for hello handshake (ADR-0009).
]]

local Config = require(script.Parent.Parent.core.Config)

local ProjectSettings = {}

local pluginRef: Plugin? = nil

function ProjectSettings.init(plugin: Plugin)
	pluginRef = plugin
end

function ProjectSettings.getProjectName(): string
	if pluginRef == nil then
		return ""
	end
	local ok, value = pcall(function()
		return pluginRef:GetSetting(Config.SETTING_PROJECT_NAME)
	end)
	if ok and type(value) == "string" then
		return value
	end
	return ""
end

function ProjectSettings.setProjectName(name: string)
	if pluginRef == nil then
		return
	end
	pcall(function()
		pluginRef:SetSetting(Config.SETTING_PROJECT_NAME, name)
	end)
end

return ProjectSettings
