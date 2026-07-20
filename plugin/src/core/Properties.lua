--[[
	Property + attribute extraction — ADR-0012 allowlist.
	Reads Instance via pcall; never throws.
]]

local Properties = {}

local ALLOWLIST = {
	Enabled = true,
	Disabled = true,
	Value = true,
	Text = true,
	PlaceholderText = true,
	Font = true,
	TextSize = true,
	BrickColor = true,
	Color = true,
	Color3 = true,
	Transparency = true,
	Material = true,
	Size = true,
	CFrame = true,
	Position = true,
	Orientation = true,
	Anchored = true,
	CanCollide = true,
	Locked = true,
	Massless = true,
	Image = true,
	ImageColor3 = true,
	BackgroundColor3 = true,
	BackgroundTransparency = true,
	BorderSizePixel = true,
	ZIndex = true,
	LayoutOrder = true,
	SortOrder = true,
	FillDirection = true,
	HorizontalAlignment = true,
	VerticalAlignment = true,
	Padding = true,
	TextColor3 = true,
	TextTransparency = true,
	TextWrapped = true,
	TextXAlignment = true,
	TextYAlignment = true,
	ScrollBarThickness = true,
	CanvasSize = true,
	AutomaticSize = true,
	Visible = true,
	ClipsDescendants = true,
	RunContext = true,
}

local NEVER = {
	Name = true,
	Parent = true,
	UniqueId = true,
	SourceAssetId = true,
	Source = true, -- scripts: lives in PullItem.source
}

local function isInstanceRef(value: any): boolean
	return typeof(value) == "Instance"
end

local function encodeValue(value: any): any
	local t = typeof(value)
	if t == "string" or t == "number" or t == "boolean" then
		return value
	elseif t == "Vector3" then
		return { x = value.X, y = value.Y, z = value.Z }
	elseif t == "Vector2" then
		return { x = value.X, y = value.Y }
	elseif t == "Color3" then
		return { r = value.R, g = value.G, b = value.B }
	elseif t == "UDim" then
		return { scale = value.Scale, offset = value.Offset }
	elseif t == "UDim2" then
		return {
			x = { scale = value.X.Scale, offset = value.X.Offset },
			y = { scale = value.Y.Scale, offset = value.Y.Offset },
		}
	elseif t == "CFrame" then
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = value:GetComponents()
		return {
			x = x,
			y = y,
			z = z,
			r00 = r00,
			r01 = r01,
			r02 = r02,
			r10 = r10,
			r11 = r11,
			r12 = r12,
			r20 = r20,
			r21 = r21,
			r22 = r22,
		}
	elseif t == "BrickColor" then
		return value.Name
	elseif t == "EnumItem" then
		return tostring(value)
	elseif t == "NumberRange" then
		return { min = value.Min, max = value.Max }
	elseif t == "NumberSequence" or t == "ColorSequence" then
		return nil -- skip complex sequences in v1
	elseif t == "Rect" then
		return { minX = value.Min.X, minY = value.Min.Y, maxX = value.Max.X, maxY = value.Max.Y }
	end
	return nil
end

function Properties.extract(instance: Instance): ({ [string]: any }?, { [string]: any }?)
	local props: { [string]: any } = {}
	local propCount = 0

	for name in pairs(ALLOWLIST) do
		if not NEVER[name] then
			local ok, value = pcall(function()
				return (instance :: any)[name]
			end)
			if ok and value ~= nil and not isInstanceRef(value) then
				local encoded = encodeValue(value)
				if encoded ~= nil then
					props[name] = encoded
					propCount += 1
				end
			end
		end
	end

	local attrs: { [string]: any } = {}
	local attrCount = 0
	local okAttrs, attributeMap = pcall(function()
		return instance:GetAttributes()
	end)
	if okAttrs and type(attributeMap) == "table" then
		for key, value in pairs(attributeMap) do
			if type(key) == "string" and not isInstanceRef(value) then
				local encoded = encodeValue(value)
				if encoded ~= nil then
					attrs[key] = encoded
					attrCount += 1
				end
			end
		end
	end

	local outProps = if propCount > 0 then props else nil
	local outAttrs = if attrCount > 0 then attrs else nil
	return outProps, outAttrs
end

return Properties
