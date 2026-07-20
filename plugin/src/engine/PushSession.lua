--[[
	One push at a time: receive batches, apply script Source, ack with
	applied/errors (Phase 4, ADR-0010, docs/protocol-spec.md).

	Path → Instance resolution reuses Walker's path computation so push
	and pull share one naming scheme (ADR-0012).
]]

local Config = require(script.Parent.Parent.core.Config)
local Permissions = require(script.Parent.Permissions)
local Protocol = require(script.Parent.Parent.core.Protocol)
local Walker = require(script.Parent.Walker)

local PushSession = {}

export type SendFn = (message: { [string]: any }) -> ()
export type LogFn = (line: string) -> ()

export type Session = {
	inProgress: boolean,
	requestId: string?,
	handlePushRequest: (msg: { [string]: any }, sessionToken: string) -> (),
	handlePushBatch: (msg: { [string]: any }, sessionToken: string) -> (),
	handlePushComplete: (msg: { [string]: any }, sessionToken: string) -> (),
	abandon: (reason: string) -> (),
}

local function isScriptInstance(inst: Instance): boolean
	local cn = inst.ClassName
	return cn == "Script" or cn == "LocalScript" or cn == "ModuleScript"
end

function PushSession.new(send: SendFn, log: LogFn): Session
	local self = {
		inProgress = false,
		requestId = nil :: string?,
	}

	local sessionToken = ""
	local expectedBatches = 0
	local expectedItems = 0
	local receivedBatches: { [number]: boolean } = {}
	local receivedBatchCount = 0
	local pathIndex: { [string]: Instance } = {}
	local indexReady = false

	local function reset()
		self.inProgress = false
		self.requestId = nil
		sessionToken = ""
		expectedBatches = 0
		expectedItems = 0
		receivedBatches = {}
		receivedBatchCount = 0
		pathIndex = {}
		indexReady = false
	end

	local function ensureIndex(): boolean
		if indexReady then
			return true
		end
		local result = Walker.buildScriptPathIndex("game")
		if not result.ok then
			send(Protocol.errorMessage(
				result.errorCode or "INTERNAL_ERROR",
				result.errorMessage or "failed to build path index for push",
				sessionToken
			))
			return false
		end
		pathIndex = result.index or {}
		indexReady = true
		local n = 0
		for _ in pairs(pathIndex) do
			n += 1
		end
		log(string.format("push path index ready — %d script path(s)", n))
		return true
	end

	local function applyItem(item: any): (boolean, string?, string?)
		if type(item) ~= "table" then
			return false, "PUSH_APPLY_FAILED", "item is not an object"
		end
		local itemPath = item.path
		local source = item.source
		if type(itemPath) ~= "string" or itemPath == "" then
			return false, "PUSH_APPLY_FAILED", "item missing path"
		end
		if type(source) ~= "string" then
			return false, "PUSH_APPLY_FAILED", "item missing source string"
		end

		-- Defense in depth: reject path escape attempts (protocol PATH_OUTSIDE_ROOT).
		if string.find(itemPath, "%.%.", 1, true) or string.sub(itemPath, 1, 1) == "/" then
			return false, "PATH_OUTSIDE_ROOT", "path is not a project-relative posix path"
		end

		local inst = pathIndex[itemPath]
		if inst == nil then
			return false, "PUSH_APPLY_FAILED", "no script instance at path (pull first, or path unknown)"
		end
		if not isScriptInstance(inst) then
			return false, "PUSH_APPLY_FAILED", "instance at path is not a script"
		end

		local ok, err = pcall(function()
			(inst :: any).Source = source
		end)
		if not ok then
			return false, "PUSH_APPLY_FAILED", "failed to set Source: " .. tostring(err)
		end
		return true, nil, nil
	end

	function self.abandon(reason: string)
		if self.inProgress then
			log("push abandoned: " .. reason)
		end
		reset()
	end

	function self.handlePushRequest(msg: { [string]: any }, token: string)
		if self.inProgress then
			send(Protocol.errorMessage(
				"INTERNAL_ERROR",
				"a push is already in progress",
				token,
				nil,
				{ requestId = self.requestId }
			))
			return
		end

		local perm = Permissions.checkScriptInjection()
		if not perm.ok then
			send(Protocol.errorMessage(
				perm.code or "PERMISSION_MISSING_SCRIPT_INJECTION",
				perm.message or "Script Injection permission is required for push",
				token
			))
			return
		end

		local requestId = msg.requestId
		if type(requestId) ~= "string" or requestId == "" then
			send(Protocol.errorMessage("INTERNAL_ERROR", "push_request missing requestId", token))
			return
		end

		local totalBatches = msg.totalBatches
		local totalItems = msg.totalItems
		if type(totalBatches) ~= "number" or totalBatches < 0 then
			send(Protocol.errorMessage("INTERNAL_ERROR", "push_request missing totalBatches", token))
			return
		end
		if type(totalItems) ~= "number" or totalItems < 0 then
			send(Protocol.errorMessage("INTERNAL_ERROR", "push_request missing totalItems", token))
			return
		end

		self.inProgress = true
		self.requestId = requestId
		sessionToken = token
		expectedBatches = totalBatches
		expectedItems = totalItems
		receivedBatches = {}
		receivedBatchCount = 0
		pathIndex = {}
		indexReady = false

		log(string.format(
			"push_request id=%s totalBatches=%d totalItems=%d",
			requestId,
			totalBatches,
			totalItems
		))

		-- Empty push: wait for push_complete only.
		if totalBatches == 0 then
			return
		end

		if not ensureIndex() then
			reset()
			return
		end
	end

	function self.handlePushBatch(msg: { [string]: any }, token: string)
		if not self.inProgress or self.requestId == nil then
			send(Protocol.errorMessage(
				"UNKNOWN_REQUEST_ID",
				"no push in progress",
				token
			))
			return
		end
		if msg.requestId ~= self.requestId then
			send(Protocol.errorMessage(
				"UNKNOWN_REQUEST_ID",
				"push_batch requestId does not match active push",
				token
			))
			return
		end
		if token ~= sessionToken then
			return
		end

		local batchIndex = msg.batchIndex
		if type(batchIndex) ~= "number" then
			send(Protocol.errorMessage("INTERNAL_ERROR", "push_batch missing batchIndex", token))
			return
		end

		if receivedBatches[batchIndex] then
			log(string.format("duplicate push_batch %d — re-acking", batchIndex))
			-- Re-ack empty applied to free the sender? Better re-apply is idempotent for Source.
			-- Still re-process for simplicity/idempotency of Source assignment.
		end

		if not ensureIndex() then
			reset()
			return
		end

		local items = msg.items
		if type(items) ~= "table" then
			send(Protocol.errorMessage("INTERNAL_ERROR", "push_batch missing items", token))
			return
		end

		if #items > Config.MAX_BATCH_ITEMS then
			send(Protocol.errorMessage(
				"BATCH_TOO_LARGE",
				string.format("batch has %d items (max %d)", #items, Config.MAX_BATCH_ITEMS),
				token
			))
			return
		end

		local applied: { string } = {}
		local errors: { any } = {}

		for _, item in ipairs(items) do
			local ok, code, message = applyItem(item)
			local itemPath = if type(item) == "table" and type(item.path) == "string" then item.path else "?"
			if ok then
				table.insert(applied, itemPath)
			else
				table.insert(errors, {
					path = itemPath,
					code = code or "PUSH_APPLY_FAILED",
					message = message or "apply failed",
				})
			end
		end

		if not receivedBatches[batchIndex] then
			receivedBatches[batchIndex] = true
			receivedBatchCount += 1
		end

		log(string.format(
			"← push_batch %d/%d applied=%d errors=%d",
			batchIndex + 1,
			expectedBatches,
			#applied,
			#errors
		))
		send(Protocol.pushBatchAck(sessionToken, self.requestId :: string, batchIndex, applied, errors))
	end

	function self.handlePushComplete(msg: { [string]: any }, token: string)
		if not self.inProgress then
			return
		end
		if msg.requestId ~= self.requestId then
			log("ignoring push_complete for unknown requestId")
			return
		end
		log(string.format(
			"push complete id=%s batches=%d/%d (expected items=%d)",
			tostring(self.requestId),
			receivedBatchCount,
			expectedBatches,
			expectedItems
		))
		reset()
	end

	return self
end

return PushSession
