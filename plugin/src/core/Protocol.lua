--[[
	Message constructors + encode/decode for the FER bridge protocol.
]]

local Config = require(script.Parent.Config)

local HttpService = game:GetService("HttpService")

local Protocol = {}

local function sortKeys(value: any): any
	if type(value) ~= "table" then
		return value
	end
	-- Detect array
	local isArray = true
	local maxIndex = 0
	local count = 0
	for k, _ in pairs(value) do
		count += 1
		if type(k) ~= "number" then
			isArray = false
			break
		end
		if k > maxIndex then
			maxIndex = k
		end
	end
	if isArray and maxIndex == count then
		local arr = {}
		for i = 1, count do
			arr[i] = sortKeys(value[i])
		end
		return arr
	end
	local keys = {}
	for k in pairs(value) do
		if type(k) == "string" then
			table.insert(keys, k)
		end
	end
	table.sort(keys)
	-- Return a new dictionary; JSONEncode in Luau does not guarantee key order,
	-- but we still normalize nested values. Wire size stability is best-effort.
	local out = {}
	for _, k in ipairs(keys) do
		out[k] = sortKeys(value[k])
	end
	return out
end

function Protocol.encode(message: { [string]: any }): string
	return HttpService:JSONEncode(sortKeys(message))
end

function Protocol.decode(raw: string): ({ [string]: any }?, string?)
	local ok, parsed = pcall(function()
		return HttpService:JSONDecode(raw)
	end)
	if not ok or type(parsed) ~= "table" then
		return nil, "invalid JSON"
	end
	return parsed, nil
end

export type HelloOpts = {
	placeId: number?,
	placeName: string?,
	intent: string?, -- "connect" | "create"
}

--- Build hello (ADR-0009 / ADR-0016). Optional place fields when published.
function Protocol.hello(projectName: string, opts: HelloOpts?): { [string]: any }
	local msg: { [string]: any } = {
		type = "hello",
		protocolVersion = Config.PROTOCOL_VERSION,
		projectName = projectName,
		pluginVersion = Config.PLUGIN_VERSION,
	}
	if opts then
		local placeId = opts.placeId
		if type(placeId) == "number" and placeId > 0 then
			msg.placeId = placeId
		end
		if type(opts.placeName) == "string" and opts.placeName ~= "" then
			msg.placeName = opts.placeName
		end
		if opts.intent == "create" or opts.intent == "connect" then
			msg.intent = opts.intent
		end
	end
	return msg
end

function Protocol.errorMessage(
	code: string,
	message: string,
	sessionToken: string?,
	path: string?,
	details: { [string]: any }?
): { [string]: any }
	local msg: { [string]: any } = {
		type = "error",
		protocolVersion = Config.PROTOCOL_VERSION,
		code = code,
		message = message,
	}
	if sessionToken ~= nil then
		msg.sessionToken = sessionToken
	end
	if path ~= nil then
		msg.path = path
	end
	if details ~= nil then
		msg.details = details
	end
	return msg
end

function Protocol.pullBatch(
	sessionToken: string,
	requestId: string,
	batchIndex: number,
	totalBatches: number,
	items: { any }
): { [string]: any }
	return {
		type = "pull_batch",
		protocolVersion = Config.PROTOCOL_VERSION,
		sessionToken = sessionToken,
		requestId = requestId,
		batchIndex = batchIndex,
		totalBatches = totalBatches,
		items = items,
	}
end

function Protocol.pullComplete(sessionToken: string, requestId: string, itemCount: number): { [string]: any }
	return {
		type = "pull_complete",
		protocolVersion = Config.PROTOCOL_VERSION,
		sessionToken = sessionToken,
		requestId = requestId,
		itemCount = itemCount,
	}
end

return Protocol
