--[[
	Instance kind classification — ADR-0012 / docs/ignored-services.md.
]]

local Config = require(script.Parent.Config)

local Kind = {}

export type InstanceKind = "script" | "folder" | "instance" | "unrepresentable"

function Kind.isUnrepresentable(className: string): boolean
	return Config.UNREPRESENTABLE_CLASSES[className] == true
end

function Kind.skipChildren(className: string): boolean
	return Config.SKIP_CHILDREN_CLASSES[className] == true
end

function Kind.classify(className: string): InstanceKind
	if className == "Script" or className == "LocalScript" or className == "ModuleScript" then
		return "script"
	end
	if Kind.isUnrepresentable(className) then
		return "unrepresentable"
	end
	if className == "Folder" then
		return "folder"
	end
	return "instance"
end

function Kind.isScript(className: string): boolean
	return className == "Script" or className == "LocalScript" or className == "ModuleScript"
end

return Kind
