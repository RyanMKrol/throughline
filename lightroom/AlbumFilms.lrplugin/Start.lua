--[[ Makes film previews for the photo album picker.

The app writes job.lua beside this catalog, and this puts each film on each photo and saves a picture.
It works only in the catalog named below. In any other catalog it does nothing at all.
Deleting job.lua stops it. See src/stages/films.ts for the other half. ]]

local LrApplication = import 'LrApplication'
local LrApplicationView = import 'LrApplicationView'
local LrExportSession = import 'LrExportSession'
local LrFileUtils = import 'LrFileUtils'
local LrPathUtils = import 'LrPathUtils'
local LrSelection = import 'LrSelection'
local LrTasks = import 'LrTasks'

local CATALOG = "Album film previews.lrcat"
local VERSION = 6 -- raise this with every change here, and in src/stages/films.ts
-- Auto's changes to brightness are kept. The rest of what it does would mix with the film's own look.
local KEEP = { "Exposure2012", "Highlights2012", "Shadows2012", "Whites2012", "Blacks2012" }
local CLEAR = { "Contrast2012", "Vibrance", "Saturation" }

-- Reloading the plug-in starts this file again. Only the newest copy carries on.
_G.albumFilms = (_G.albumFilms or 0) + 1
local mine = _G.albumFilms

local function write(path, text)
	local f = assert(io.open(path .. ".part", "w")); f:write(text); f:close()
	if LrFileUtils.exists(path) then LrFileUtils.delete(path) end
	assert(LrFileUtils.move(path .. ".part", path), "could not write " .. path)
end

local function readJob(path)
	if not LrFileUtils.exists(path) then return nil end
	local make = loadstring(LrFileUtils.readFile(path) or "")
	if not make then return nil end
	return make() -- the app writes it, and lua() in films.ts makes sure it is only data
end

local function change(catalog, name, what)
	local how = catalog:withWriteAccessDo(name, what, { timeout = 60 })
	assert(how ~= "aborted", "Lightroom was busy and could not make the change")
end

-- Saves each photo as it looks now, all in one go, which is faster than one at a time.
-- A picture gets its real name only once it is complete. done(i, why) hears how each one went.
local function pictures(photos, job, names, done)
	local making = LrPathUtils.child(job.out, "making")
	LrFileUtils.createAllDirectories(making)
	local session = LrExportSession({ photosToExport = photos, exportSettings = {
		LR_exportServiceProvider = "com.adobe.ag.export.file",
		LR_export_destinationType = "specificFolder", LR_export_destinationPathPrefix = making, LR_export_useSubfolder = false,
		LR_collisionHandling = "overwrite", LR_export_postProcessing = "doNothing", LR_reimportExportedPhoto = false,
		LR_format = "JPEG", LR_jpeg_quality = 0.92, LR_jpeg_useLimitSize = false, LR_export_colorSpace = "sRGB", LR_export_bitDepth = 8,
		LR_size_doConstrain = true, LR_size_resizeType = "longEdge", LR_size_maxWidth = job.px, LR_size_maxHeight = job.px, LR_size_units = "pixels", LR_size_doNotEnlarge = true,
		LR_minimizeEmbeddedMetadata = true, LR_removeLocationMetadata = true, LR_useWatermark = false, LR_outputSharpeningOn = false,
	} })
	local left = #photos
	for _, rendition in session:renditions({ stopIfCanceled = true }) do
		local ok, path = rendition:waitForRender()
		for i, photo in ipairs(photos) do
			if photo == rendition.photo then
				left = left - 1
				if ok and not LrFileUtils.move(path, names[i]) then ok, path = false, "could not move the picture into place" end
				done(i, not ok and (path or "Lightroom could not save the picture") or nil)
			end
		end
	end
	assert(left == 0, "Lightroom left out " .. left .. " pictures")
end

local function values(photo)
	local s, out = photo:getDevelopSettings(), {}
	for _, k in ipairs(KEEP) do out[k] = s[k] or 0 end
	return out
end

-- Lightroom's own Smart Preview: the same raw picture at 2560 pixels. A full camera file takes seconds to draw for every
-- film, so the films go on a copy of this. With the Library showing it takes about a second, and in Develop about five.
local function smaller(photo, to)
	photo:buildSmartPreview()
	local info
	for _ = 1, 120 do
		info = photo:getRawMetadata("smartPreviewInfo")
		if info and info.smartPreviewPath then break end
		LrTasks.sleep(0.25)
	end
	assert(info and info.smartPreviewPath, "Lightroom made no Smart Preview")
	if LrFileUtils.exists(to) then LrFileUtils.delete(to) end
	assert(LrFileUtils.copy(info.smartPreviewPath, to), "could not copy the Smart Preview")
end

-- Takes the app's own copies out of this catalog. The app deletes the files afterwards.
-- Lightroom can only remove what is selected, so nothing happens unless exactly those photos are.
local function clear(catalog, folder)
	local function ours()
		local found = {}
		for _, photo in ipairs(catalog:getAllPhotos()) do
			local path = photo:getRawMetadata("path") -- nothing, for a moment, once a photo has been removed
			if path and LrPathUtils.parent(path) == folder then found[#found + 1] = photo end
		end
		return found
	end
	local these = ours()
	if #these == 0 then return end
	assert(LrSelection.removeFromCatalog, "clearing up needs Lightroom Classic 14.3 or newer")
	LrApplicationView.switchToModule("library")
	catalog:setActiveSources({ catalog.kAllPhotos })
	LrApplicationView.showView("grid") -- anywhere else, Lightroom acts on one photo only
	local wanted = {}
	for _, photo in ipairs(these) do wanted[photo.localIdentifier] = true end
	local function exact()
		local got = catalog:getTargetPhotos()
		if #got ~= #these then return false end
		for _, photo in ipairs(got) do if not wanted[photo.localIdentifier] then return false end end
		return catalog:getTargetPhoto() ~= nil and LrApplicationView.getCurrentModuleName() == "library"
	end
	local ready = false
	for _ = 1, 30 do
		catalog:setSelectedPhotos(these[1], these)
		LrTasks.sleep(0.5)
		if exact() then ready = true break end
	end
	assert(ready, "Lightroom would not select the photos to clear")
	for _, photo in ipairs(these) do LrTasks.pcall(function() photo:deleteSmartPreview() end) end
	assert(exact(), "the selection changed, so nothing was cleared")
	LrSelection.removeFromCatalog()
	for _ = 1, 40 do if #ours() == 0 then return end LrTasks.sleep(0.5) end
	error("Lightroom did not clear the photos. It may be asking you something")
end

-- A photo of a job as Lightroom has it, taking it in first if need be.
local function open(catalog, p)
	local photo = catalog:findPhotoByPath(p.path)
	if not photo then
		change(catalog, "Add a photo for film previews", function() photo = catalog:addPhoto(p.path) end)
		photo = photo or catalog:findPhotoByPath(p.path)
	end
	return assert(photo, "Lightroom could not open " .. p.path)
end

-- The slow part, done once for each photo: Auto's brightness, a small raw copy, and a picture without a film.
-- ready.txt is written last, and tells the app that the photo is done.
local function ready(catalog, job, stopped)
	LrApplicationView.switchToModule("library") -- everything here is several times slower in Develop
	local fine = {}
	local function to(p, name) return LrPathUtils.child(LrPathUtils.child(job.out, p.id), name) end
	local function bad(p, why) write(to(p, "ready.err"), tostring(why)) end
	for _, p in ipairs(job.photos) do
		if stopped() then return end
		LrFileUtils.createAllDirectories(LrPathUtils.child(job.out, p.id))
		local ok, why = LrTasks.pcall(function()
			local photo = open(catalog, p)
			if not p.base then
				-- The last "true" makes Lightroom work the values out now. Without it they stay at 0.
				change(catalog, "Auto", function() photo:applyDevelopSettings({ AutoTone = true }, "Auto", true) end)
				p.base = values(photo)
				for _, k in ipairs(KEEP) do assert(p.base[k] > -1000, "Lightroom's Auto gave no brightness") end
			end
			smaller(photo, LrPathUtils.removeExtension(p.path) .. "-small.dng")
			-- Without a film: back to the camera's own starting profile, with the brightness changes.
			local start = { Look = {}, ConvertToGrayscale = false }
			for _, k in ipairs(KEEP) do start[k] = p.base[k] end
			for _, k in ipairs(CLEAR) do start[k] = 0 end
			change(catalog, "Brightness only", function() photo:applyDevelopSettings(start, "Brightness only") end)
			fine[#fine + 1] = { p = p, photo = photo }
		end)
		if not ok then bad(p, why) end
	end
	if #fine == 0 then return end
	-- With the full files out of reach, Lightroom draws from its Smart Previews, which is four times as fast and looks the same.
	-- They go back afterwards, because it can't be sure to clear a photo whose file is missing.
	local photos, names = {}, {}
	for i, f in ipairs(fine) do photos[i] = f.photo; names[i] = to(f.p, "base.jpg"); LrFileUtils.move(f.p.path, f.p.path .. ".away") end
	local told = {}
	local ok, why = LrTasks.pcall(pictures, photos, job, names, function(i, err)
		told[i] = true
		if err then return bad(fine[i].p, err) end
		local lines = {}
		for _, k in ipairs(KEEP) do lines[#lines + 1] = k .. "=" .. tostring(fine[i].p.base[k]) end
		write(to(fine[i].p, "ready.txt"), table.concat(lines, "\n") .. "\n")
	end)
	for i, f in ipairs(fine) do
		if LrFileUtils.exists(f.p.path .. ".away") then LrFileUtils.move(f.p.path .. ".away", f.p.path) end
		if not ok and not told[i] then bad(f.p, why) end
	end
end

-- Puts films on photos that are ready.
local function run(catalog, job, stopped)
	-- Away from Develop, so Lightroom isn't also redrawing every change on screen.
	LrApplicationView.switchToModule("library")
	local photos, folder = {}, {}
	for i, p in ipairs(job.photos) do
		photos[i] = open(catalog, p)
		folder[i] = LrPathUtils.child(job.out, p.id)
		LrFileUtils.createAllDirectories(folder[i])
		for _, k in ipairs(CLEAR) do p.base[k] = 0 end
	end
	-- One film at a time across all the photos, so a stopped run has whole films to compare.
	for n, look in ipairs(job.looks) do
		if stopped() then return end
		local these, names, wait = {}, {}, {}
		local function bad(i, why) write((wait[i]:gsub("%.jpg$", ".err")), tostring(why)); wait[i] = nil end
		for i, p in ipairs(job.photos) do
			if p.looks["n" .. n] then
				local to = LrPathUtils.child(folder[i], look.id .. ".jpg")
				wait[i] = to
				local ok, why = LrTasks.pcall(function()
					local set = {}
					for k, v in pairs(p.base) do set[k] = v end
					set.Look = look.settings
					set.ConvertToGrayscale = look.settings.Parameters.ConvertToGrayscale == true
					change(catalog, "Try a film", function() photos[i]:applyDevelopSettings(set, look.settings.Name) end)
					local got = photos[i]:getDevelopSettings().Look
					assert(got and got.UUID == look.settings.UUID, "Lightroom did not accept the film")
				end)
				if ok then these[#these + 1] = photos[i]; names[#names + 1] = to else bad(i, why) end
			end
		end
		if #these > 0 then
			local function which(name) for i, to in pairs(wait) do if to == name then return i end end end
			local ok, why = LrTasks.pcall(pictures, these, job, names, function(k, err) local i = which(names[k]); if err then bad(i, err) else wait[i] = nil end end)
			if not ok then for i in pairs(wait) do bad(i, why) end end
		end
	end
end

LrTasks.startAsyncTask(function()
	local catalog = LrApplication.activeCatalog()
	if LrPathUtils.leafName(catalog:getPath()) ~= CATALOG then return end
	local home = LrPathUtils.parent(catalog:getPath())
	local jobPath, alivePath = LrPathUtils.child(home, "job.lua"), LrPathUtils.child(home, "alive.txt")
	local last = "" -- the job already dealt with
	local function say(state, id, why)
		-- LrTasks.pcall, because Lightroom's file calls can pause, and Lua's own pcall doesn't allow that.
		LrTasks.pcall(write, alivePath, "version=" .. VERSION .. "\nstate=" .. state .. "\njob=" .. (id or "") .. "\nerror=" .. (tostring(why or ""):gsub("[\r\n]+", " ")) .. "\n")
	end
	local state, id, why = "waiting", "", nil
	while _G.albumFilms == mine do
		local fine, job = LrTasks.pcall(readJob, jobPath)
		if fine and job and job.id ~= last then
			last, id = job.id, job.id
			-- Lightroom can be slow on one step, so this says it is alive all the while.
			local working = true
			LrTasks.startAsyncTask(function() while working do say("working", id) LrTasks.sleep(3) end end)
			local function stopped() return _G.albumFilms ~= mine or not LrFileUtils.exists(jobPath) end
			local ok, err
			if job.clear then ok, err = LrTasks.pcall(clear, catalog, LrPathUtils.child(home, "photos"))
			else ok, err = LrTasks.pcall(job.ready and ready or run, catalog, job, stopped) end
			working = false
			state, why = ok and "done" or "failed", not ok and err or nil
		end
		say(state, id, why)
		LrTasks.sleep(2)
	end
end)
