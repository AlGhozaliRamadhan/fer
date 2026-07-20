--[[
	Instance → PullItem fields (path supplied by Walker).
]]

local Kind = require(script.Parent.Kind)
local Properties = require(script.Parent.Properties)

local Serializer = {}

export type PullItem = {
	path: string,
	kind: string,
	className: string,
	source: string?,
	properties: { [string]: any }?,
	attributes: { [string]: any }?,
	originalName: string,
	siblingOrder: number?,
	needsManualExport: boolean?,
}

function Serializer.serialize(
	instance: Instance,
	path: string,
	siblingOrder: number?
): PullItem
	local className = instance.ClassName
	local kind = Kind.classify(className)
	local item: PullItem = {
		path = path,
		kind = kind,
		className = className,
		originalName = instance.Name,
		siblingOrder = siblingOrder,
	}

	if kind == "unrepresentable" then
		item.needsManualExport = true
		return item
	end

	if kind == "script" then
		local ok, source = pcall(function()
			return (instance :: any).Source
		end)
		if ok and type(source) == "string" then
			item.source = source
		else
			item.source = ""
		end
		-- Optional RunContext only
		local props, attrs = Properties.extract(instance)
		if props then
			local slim: { [string]: any } = {}
			if props.RunContext ~= nil then
				slim.RunContext = props.RunContext
			end
			if props.Enabled ~= nil then
				slim.Enabled = props.Enabled
			end
			if next(slim) ~= nil then
				item.properties = slim
			end
		end
		if attrs then
			item.attributes = attrs
		end
		return item
	end

	local props, attrs = Properties.extract(instance)
	if props then
		item.properties = props
	end
	if attrs then
		item.attributes = attrs
	end
	return item
end

return Serializer
