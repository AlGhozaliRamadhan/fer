--[[
	Filesystem naming — docs/naming-convention.md + ADR-0008.
	Pure string logic; no DataModel dependency.
]]

local Naming = {}

local ILLEGAL: { [number]: boolean } = {}
for _, ch in ipairs({
	string.byte("<"),
	string.byte(">"),
	string.byte(":"),
	string.byte('"'),
	string.byte("/"),
	string.byte("\\"),
	string.byte("|"),
	string.byte("?"),
	string.byte("*"),
}) do
	ILLEGAL[ch] = true
end
-- control characters U+0000–U+001F
for i = 0, 31 do
	ILLEGAL[i] = true
end

local RESERVED = {
	CON = true,
	PRN = true,
	AUX = true,
	NUL = true,
	COM1 = true,
	COM2 = true,
	COM3 = true,
	COM4 = true,
	COM5 = true,
	COM6 = true,
	COM7 = true,
	COM8 = true,
	COM9 = true,
	LPT1 = true,
	LPT2 = true,
	LPT3 = true,
	LPT4 = true,
	LPT5 = true,
	LPT6 = true,
	LPT7 = true,
	LPT8 = true,
	LPT9 = true,
}

local function hexCodepoint(cp: number): string
	local hex = string.format("%X", cp)
	if #hex < 4 then
		hex = string.rep("0", 4 - #hex) .. hex
	end
	return "%{" .. hex .. "}"
end

local function isIllegalCodepoint(cp: number): boolean
	if cp == string.byte("%") then
		return true
	end
	if cp <= 0x1F then
		return true
	end
	return ILLEGAL[cp] == true
end

--[[
	Escape a single path segment (Roblox instance name → filesystem segment).
]]
function Naming.escape(name: string): string
	if name == "" then
		return name
	end

	local parts = {}
	for _, cp in utf8.codes(name) do
		if isIllegalCodepoint(cp) then
			table.insert(parts, hexCodepoint(cp))
		else
			table.insert(parts, utf8.char(cp))
		end
	end
	local escaped = table.concat(parts)

	-- Trailing run of '.' or ' ' only (Windows).
	local trailStart = #escaped + 1
	for i = #escaped, 1, -1 do
		local c = string.sub(escaped, i, i)
		if c == "." or c == " " then
			trailStart = i
		else
			break
		end
	end
	if trailStart <= #escaped then
		local head = string.sub(escaped, 1, trailStart - 1)
		local trail = string.sub(escaped, trailStart)
		local trailEsc = {}
		for _, cp in utf8.codes(trail) do
			table.insert(trailEsc, hexCodepoint(cp))
		end
		escaped = head .. table.concat(trailEsc)
	end

	-- Windows reserved device names (case-insensitive), with or without extension.
	local base = escaped
	local dot = string.find(escaped, ".", 1, true)
	if dot then
		base = string.sub(escaped, 1, dot - 1)
	end
	if RESERVED[string.upper(base)] then
		local first = utf8.codepoint(escaped, 1)
		local rest = string.sub(escaped, utf8.offset(escaped, 2) or (#escaped + 1))
		escaped = hexCodepoint(first) .. rest
	end

	return escaped
end

--[[
	Collision allocation among siblings.
	collisionMap: { [caseKey] = countSeen } mutated in place.
	Returns filesystem base name (escaped + optional ~N) and siblingOrder or nil.
	siblingOrder is set only when a ~N suffix was applied (2nd+ collision).
]]
function Naming.allocateCollision(escaped: string, collisionMap: { [string]: number }): (string, number?)
	local key = string.lower(escaped)
	local seen = collisionMap[key]
	if seen == nil then
		collisionMap[key] = 1
		return escaped, nil
	end
	local nextN = seen + 1
	collisionMap[key] = nextN
	-- ~2 for second, ~3 for third, ...
	return escaped .. "~" .. tostring(nextN), nextN
end

--[[
	Insert a ~N suffix before a known extension, or append for bare directory names.
	baseWithCollision already includes ~N on the whole escaped name from allocateCollision;
	for files we need ~N before extension. allocateCollision is applied to the *stem*
	only — callers pass the stem (escaped name without extension).
]]
function Naming.withExtension(stem: string, ext: string): string
	if ext == "" then
		return stem
	end
	if string.sub(ext, 1, 1) ~= "." then
		ext = "." .. ext
	end
	return stem .. ext
end

function Naming.joinPath(parent: string, segment: string): string
	if parent == "" or parent == nil then
		return segment
	end
	if segment == "" then
		return parent
	end
	return parent .. "/" .. segment
end

function Naming.scriptExtension(className: string): string
	if className == "Script" then
		return ".server.lua"
	elseif className == "LocalScript" then
		return ".client.lua"
	elseif className == "ModuleScript" then
		return ".lua"
	end
	return ".lua"
end

return Naming
