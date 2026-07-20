--[[
	DataModel walk → ordered PullItem list.
	ADR-0011 walk scope + ADR-0012 path/kind rules + docs/naming-convention.md.
]]

local Config = require(script.Parent.Parent.core.Config)
local Kind = require(script.Parent.Parent.core.Kind)
local Naming = require(script.Parent.Parent.core.Naming)
local Serializer = require(script.Parent.Parent.core.Serializer)

local Walker = {}

export type WalkResult = {
	ok: boolean,
	items: { Serializer.PullItem }?,
	errorCode: string?,
	errorMessage: string?,
}

local function splitRoot(root: string): { string }
	local segments = {}
	for part in string.gmatch(root, "[^%.]+") do
		table.insert(segments, part)
	end
	return segments
end

function Walker.resolveRoot(root: string?): (Instance?, string?)
	local r = root
	if r == nil or r == "" or r == "game" then
		return game, nil
	end
	local segments = splitRoot(r)
	if #segments == 0 then
		return game, nil
	end
	local startIndex = 1
	if string.lower(segments[1]) == "game" then
		startIndex = 2
	end
	if startIndex > #segments then
		return game, nil
	end
	local cur: Instance = game
	for i = startIndex, #segments do
		local child = cur:FindFirstChild(segments[i])
		if child == nil then
			return nil, string.format("could not resolve root segment %q under %s", segments[i], cur:GetFullName())
		end
		cur = child
	end
	return cur, nil
end

local function isPathExcluded(dmPathSegments: { string }): boolean
	for _, excl in Config.PATH_EXCLUDES do
		if #dmPathSegments == #excl then
			local match = true
			for i = 1, #excl do
				if dmPathSegments[i] ~= excl[i] then
					match = false
					break
				end
			end
			if match then
				return true
			end
		end
	end
	return false
end

function Walker.walk(root: string?): WalkResult
	local rootInstance, err = Walker.resolveRoot(root)
	if rootInstance == nil then
		return {
			ok = false,
			errorCode = "INVALID_ROOT",
			errorMessage = err or "invalid root",
		}
	end

	type Entry = {
		instance: Instance,
		parentIndex: number?,
		dmSegments: { string },
		childIndexes: { number },
		hasIncludedChildren: boolean,
		fsPath: string?,
		fsDir: string?, -- directory path used by children
		siblingOrder: number?,
		stem: string,
	}

	local entries: { Entry } = {}

	local function shouldEnterFromDataModel(inst: Instance): boolean
		if rootInstance ~= game then
			return true
		end
		return Config.SERVICE_ALLOWLIST[inst.Name] == true
	end

	local function visit(inst: Instance, parentIndex: number?, dmSegments: { string }, siblingMap: { [string]: number })
		if isPathExcluded(dmSegments) then
			return
		end

		local escaped = Naming.escape(inst.Name)
		local stem, siblingOrder = Naming.allocateCollision(escaped, siblingMap)

		local index = #entries + 1
		local entry: Entry = {
			instance = inst,
			parentIndex = parentIndex,
			dmSegments = dmSegments,
			childIndexes = {},
			hasIncludedChildren = false,
			siblingOrder = siblingOrder,
			stem = stem,
		}
		entries[index] = entry

		if parentIndex ~= nil then
			table.insert(entries[parentIndex].childIndexes, index)
			entries[parentIndex].hasIncludedChildren = true
		end

		if Kind.skipChildren(inst.ClassName) then
			return
		end

		local childMap: { [string]: number } = {}
		for _, child in ipairs(inst:GetChildren()) do
			local childSegs = table.clone(dmSegments)
			table.insert(childSegs, child.Name)
			visit(child, index, childSegs, childMap)
		end
	end

	if rootInstance == game then
		local topMap: { [string]: number } = {}
		for _, child in ipairs(game:GetChildren()) do
			if shouldEnterFromDataModel(child) then
				-- Each top-level service is its own collision domain? No — they are
				-- siblings under DataModel. One map is correct.
				visit(child, nil, { child.Name }, topMap)
			end
		end
	else
		local chain = {}
		local cur: Instance? = rootInstance
		while cur ~= nil and cur ~= game do
			table.insert(chain, 1, cur.Name)
			cur = cur.Parent
		end
		local map: { [string]: number } = {}
		visit(rootInstance, nil, chain, map)
	end

	local items: { Serializer.PullItem } = {}

	for _, entry in ipairs(entries) do
		local inst = entry.instance
		local stem = entry.stem
		local className = inst.ClassName
		local kind = Kind.classify(className)

		local parentDir = ""
		if entry.parentIndex ~= nil then
			parentDir = entries[entry.parentIndex].fsDir or ""
		end

		local fsPath: string
		local fsDir: string

		if kind == "script" then
			local ext = Naming.scriptExtension(className)
			if entry.hasIncludedChildren then
				-- Rojo-style: directory + init.<suffix>
				fsDir = Naming.joinPath(parentDir, stem)
				local initName = "init" .. ext
				fsPath = Naming.joinPath(fsDir, initName)
			else
				fsPath = Naming.joinPath(parentDir, Naming.withExtension(stem, ext))
				fsDir = parentDir -- children unexpected; keep parent
			end
		elseif entry.hasIncludedChildren then
			fsDir = Naming.joinPath(parentDir, stem)
			fsPath = fsDir
		elseif kind == "folder" then
			-- Empty folder still a directory
			fsDir = Naming.joinPath(parentDir, stem)
			fsPath = fsDir
		else
			-- Leaf non-script (instance or unrepresentable)
			fsPath = Naming.joinPath(parentDir, Naming.withExtension(stem, ".meta.json"))
			fsDir = parentDir
		end

		entry.fsPath = fsPath
		entry.fsDir = fsDir

		table.insert(items, Serializer.serialize(inst, fsPath, entry.siblingOrder))
	end

	return {
		ok = true,
		items = items,
	}
end

return Walker
