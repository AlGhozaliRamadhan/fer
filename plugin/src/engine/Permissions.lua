--[[
	Studio plugin permission checks.
	HTTP Requests required for WebSocket. Script Injection only needed for push (Phase 4).
]]

local Permissions = {}

export type PermissionResult = {
	ok: boolean,
	code: string?,
	message: string?,
}

--[[
	Best-effort HTTP permission probe. Studio surfaces HttpService failures
	when the plugin lacks the HTTP Requests permission.
]]
function Permissions.checkHttp(): PermissionResult
	local HttpService = game:GetService("HttpService")
	local ok, err = pcall(function()
		-- HttpEnabled is a place setting, not the plugin permission, but a
		-- missing plugin HTTP permission typically errors on network APIs.
		-- CreateWebStreamClient is the real gate; this pre-check is advisory.
		return HttpService.HttpEnabled
	end)
	if not ok then
		return {
			ok = false,
			code = "PERMISSION_MISSING_HTTP",
			message = "HTTP Requests permission is required. Enable it for the FER plugin in Plugin Management. ("
				.. tostring(err)
				.. ")",
		}
	end
	return { ok = true }
end

function Permissions.scriptInjectionNote(): string
	return "Script Injection is not required for pull. It will be required for fer push (Phase 4)."
end

return Permissions
