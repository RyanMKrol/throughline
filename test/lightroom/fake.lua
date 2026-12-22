-- A stand-in for Lightroom Classic, so the real plug-in can be run in tests.
-- Usage: lua5.1 fake.lua <plug-in folder> <catalog path>. FAKE_REFUSE names a film it won't accept.
local plugin, catalogPath = arg[1], arg[2]
local function q(s) return "'" .. s:gsub("'", "'\\''") .. "'" end
local function there(p) local f = io.open(p, "r"); if f then f:close(); return true end return false end

local threads, now = {}, 0
local module, selected, picked, view, photos, ids = "library", nil, {}, "loupe", {}, 0

local function newPhoto(path)
	local s = { Exposure2012 = 0, Highlights2012 = 0, Shadows2012 = 0, Whites2012 = 0, Blacks2012 = 0, Contrast2012 = 0, Look = { Name = "Adobe Color" } }
	ids = ids + 1
	local p = { path = path, s = s, localIdentifier = ids }
	function p:getDevelopSettings() local c = {} for k, v in pairs(self.s) do c[k] = v end return c end
	function p:applyDevelopSettings(x, _, now)
		assert(_G.writing, "needs write access")
		if x.AutoTone then assert(now, "Auto would leave the values at 0"); x = { Exposure2012 = 0.4, Highlights2012 = -20, Shadows2012 = 15, Contrast2012 = 9, Vibrance = 12 } end
		for k, v in pairs(x) do if not (k == "Look" and v.Name == os.getenv("FAKE_REFUSE")) then self.s[k] = v end end
	end
	function p:buildSmartPreview() if os.getenv("FAKE_QUIT") then os.exit(0) end if os.getenv("FAKE_BAD") and self.path:find(os.getenv("FAKE_BAD"), 1, true) then error("cannot read this photo") end if os.getenv("FAKE_NO_SMALL") then return "failed" end local f = io.open(catalogPath .. ".smart", "w"); f:write("small"); f:close(); self.smart = catalogPath .. ".smart"; return "created" end
	function p:deleteSmartPreview() self.smart = nil end
	function p:getRawMetadata(k) if k == "path" then return self.path end return self.smart and { smartPreviewPath = self.smart } end
	return p
end
local catalog = { kAllPhotos = {} }
function catalog:getPath() return catalogPath end
function catalog:withWriteAccessDo(_, f) assert(not _G.writing, "already writing"); _G.writing = true; local ok, e = pcall(f); _G.writing = false; if not ok then error(e, 0) end return "executed" end
function catalog:findPhotoByPath(p) return photos[p] end
function catalog:addPhoto(p) assert(_G.writing and there(p), "cannot add " .. p); photos[p] = newPhoto(p); return photos[p] end
function catalog:setSelectedPhotos(p, all) selected, picked = p, all end
function catalog:getTargetPhotos() return picked end
local ghosts = {} -- Lightroom still lists a removed photo for a moment, with no path.
function catalog:getAllPhotos() local all = ghosts; ghosts = {} for _, p in pairs(photos) do all[#all + 1] = p end return all end
function catalog:setActiveSources() end
-- One photo that isn't the app's, to show it is left alone. contents.txt says what the catalog holds.
photos["/elsewhere/mine.jpg"] = newPhoto("/elsewhere/mine.jpg")
local function contents() local f = io.open(catalogPath .. ".contents.txt", "w"); for path in pairs(photos) do f:write(path .. "\n") end f:close() end
function catalog:getTargetPhoto() return selected end

local sdk = {
	LrApplication = { activeCatalog = function() return catalog end },
	LrApplicationView = { switchToModule = function(m) module = m end, showView = function(v) view = v end, getCurrentModuleName = function() return module end },
	LrSelection = { removeFromCatalog = function()
		if os.getenv("FAKE_KEEP") then return end
		assert(module == "library" and view == "grid" and there(picked[1].path), "would remove only one photo")
		for _, p in ipairs(picked) do photos[p.path] = nil; ghosts[#ghosts + 1] = { localIdentifier = p.localIdentifier, getRawMetadata = function() return nil end } end
		selected, picked = nil, {}; contents()
	end },
	LrFileUtils = {
		exists = function(p) return there(p) and "file" or false end, delete = function(p) return os.remove(p) end,
		move = function(a, b) return os.rename(a, b) end, copy = function(a, b) return os.execute("cp " .. q(a) .. " " .. q(b)) == 0 end, readFile = function(p) local f = io.open(p); local s = f:read("*a"); f:close(); return s end,
		createAllDirectories = function(p) os.execute("mkdir -p " .. q(p)) end,
	},
	LrPathUtils = { removeExtension = function(p) return (p:gsub("%.[^./]*$", "")) end, leafName = function(p) return p:match("[^/]+$") end, parent = function(p) return p:match("^(.*)/") end, child = function(a, b) return a .. "/" .. b end },
	LrTasks = {
		startAsyncTask = function(f) threads[#threads + 1] = { co = coroutine.create(f), at = now } end,
		sleep = function(s) coroutine.yield(s) end,
		-- Lua 5.1 can't pause inside pcall, which is why Lightroom has its own.
		pcall = function(f, ...)
			local co = coroutine.create(f)
			local r = { coroutine.resume(co, ...) }
			while coroutine.status(co) ~= "dead" do r = { coroutine.resume(co, coroutine.yield(r[2])) } end
			return unpack(r)
		end,
	},
	-- The "picture" is a drawing whose colour comes from the settings, and changes with every film.
	LrExportSession = function(o)
		local e = o.exportSettings
		return { renditions = function() local n = 0; return function()
			n = n + 1; local photo = o.photosToExport[n]; if not photo then return nil end
			return n, { photo = photo, waitForRender = function()
				local to, f = e.LR_export_destinationPathPrefix .. "/x" .. n .. ".jpg", nil
				local n = 0; for c in (photo.s.Look.UUID or ""):gmatch(".") do n = (n * 31 + c:byte()) % 200 end
				if os.getenv("FAKE_SAME") and photo.s.Look.UUID then n = 90 end
				if photo.s.Look.Name == os.getenv("FAKE_IGNORE") then n = 0 end
				assert(os.getenv("FAKE_NO_SMALL") or photo.path:match("%-small%.dng$") or (photo.smart and not there(photo.path)), "the full file was used")
				assert(photo.s.Contrast2012 == 0 and photo.s.Vibrance == 0, "Auto's contrast was kept")
				f = io.open(to, "w"); f:write(('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="rgb(%d,%d,90)"/></svg>'):format(n, photo.s.Exposure2012 * 100)); f:close()
				coroutine.yield(0.05) -- It stays here for a moment, as Lightroom's do. The app must leave it alone until it is moved.
				return true, to
			end }
		end end }
	end,
}
function import(name) return assert(sdk[name], name) end
dofile(plugin .. "/Start.lua")

for _ = 1, 4000 do
	for i = #threads, 1, -1 do
		local t = threads[i]
		if t.at <= now then
			local ok, s = coroutine.resume(t.co)
			if not ok then error(s) end
			if coroutine.status(t.co) == "dead" then table.remove(threads, i) else t.at = now + (s or 0) end
		end
	end
	if #threads == 0 then break end
	now = now + 0.5
	os.execute("sleep 0.01")
end
