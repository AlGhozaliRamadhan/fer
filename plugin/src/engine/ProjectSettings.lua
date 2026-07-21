--[[
	Persist projectName (+ optional placeId) for hello handshake
	(ADR-0009 / ADR-0016).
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

function ProjectSettings.getPlaceId(): number?
	if pluginRef == nil then
		return nil
	end
	local ok, value = pcall(function()
		return pluginRef:GetSetting(Config.SETTING_PLACE_ID)
	end)
	if ok and type(value) == "number" and value > 0 then
		return value
	end
	if ok and type(value) == "string" then
		local n = tonumber(value)
		if n and n > 0 then
			return n
		end
	end
	return nil
end

function ProjectSettings.setPlaceId(placeId: number?)
	if pluginRef == nil then
		return
	end
	pcall(function()
		if placeId and placeId > 0 then
			pluginRef:SetSetting(Config.SETTING_PLACE_ID, placeId)
		else
			pluginRef:SetSetting(Config.SETTING_PLACE_ID, nil)
		end
	end)
end

--- Live Studio place identity (ADR-0016). PlaceId is 0 when unpublished.
function ProjectSettings.getLivePlace(): { placeId: number, placeName: string }
	local placeId = 0
	local okId, id = pcall(function()
		return game.PlaceId
	end)
	if okId and type(id) == "number" then
		placeId = id
	end
	local placeName = "Place"
	local okName, name = pcall(function()
		return game.Name
	end)
	if okName and type(name) == "string" and name ~= "" then
		placeName = name
	end
	return { placeId = placeId, placeName = placeName }
end

--- Default project name: last saved, else live place name, else "my-game".
function ProjectSettings.suggestProjectName(): string
	local saved = ProjectSettings.getProjectName()
	if saved ~= "" then
		return saved
	end
	local live = ProjectSettings.getLivePlace()
	if live.placeName ~= "" and live.placeName ~= "Place" then
		return live.placeName
	end
	return "my-game"
end

return ProjectSettings
