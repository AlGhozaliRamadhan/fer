--[[
	Partition PullItems into protocol batches — ADR-0010.
	Uses HttpService:JSONEncode for byte size (same as wire).
]]

local Config = require(script.Parent.Parent.core.Config)

local HttpService = game:GetService("HttpService")

local Batcher = {}

export type Batch = {
	batchIndex: number, -- 0-based
	items: { any },
}

local function encodedSize(items: { any }): number
	local ok, encoded = pcall(function()
		return HttpService:JSONEncode(items)
	end)
	if not ok or type(encoded) ~= "string" then
		-- Fallback estimate
		return #items * 256
	end
	return #encoded
end

function Batcher.partition(items: { any }): { Batch }
	local batches: { Batch } = {}
	if #items == 0 then
		return batches
	end

	local current: { any } = {}
	local function flush()
		if #current == 0 then
			return
		end
		table.insert(batches, {
			batchIndex = #batches,
			items = current,
		})
		current = {}
	end

	for _, item in ipairs(items) do
		if #current == 0 then
			table.insert(current, item)
			-- Single oversized item alone is OK (ADR-0010)
			if encodedSize(current) > Config.MAX_BATCH_BYTES then
				flush()
			end
		else
			table.insert(current, item)
			local tooMany = #current > Config.MAX_BATCH_ITEMS
			local tooBig = encodedSize(current) > Config.MAX_BATCH_BYTES
			if tooMany or tooBig then
				table.remove(current) -- pop item
				flush()
				table.insert(current, item)
				if encodedSize(current) > Config.MAX_BATCH_BYTES then
					flush()
				end
			end
		end
	end
	flush()
	return batches
end

return Batcher
