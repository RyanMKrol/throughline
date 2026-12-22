return {
	LrSdkVersion = 6.0,
	LrSdkMinimumVersion = 6.0,
	LrToolkitIdentifier = "local.photo-album-picker.films",
	LrPluginName = "Album film previews",
	LrInitPlugin = "Start.lua",
	LrForceInitPlugin = true, -- run when Lightroom opens, not on first use
	-- Also lets you start it by hand. Lightroom 15 loads a plug-in only when it draws a menu that names it:
	-- the first is under File, which every view has, and the second is under Library.
	LrExportMenuItems = { { title = "Watch for film previews", file = "Start.lua" } },
	LrLibraryMenuItems = { { title = "Watch for film previews", file = "Start.lua" } },
	VERSION = { major = 1, minor = 0, revision = 0 },
}
