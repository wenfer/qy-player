-- qy-pip.lua: Lua 5.1/5.2 compatible Picture-in-Picture toggle for MPV
-- Enters PiP: un-fullscreen, ontop=yes, window-scale=0.3, geometry="-24-24" (bottom-right corner).
-- Exits PiP: restores previous ontop, window-scale, and geometry cleanly.

local pip_active = false
local saved_ontop = false
local saved_scale = 1.0
local saved_geometry = ""

local function toggle_pip()
  if not pip_active then
    saved_ontop = mp.get_property_bool("ontop", false)
    saved_scale = mp.get_property_number("window-scale", 1.0) or 1.0
    saved_geometry = mp.get_property("geometry", "") or ""
    pip_active = true
    mp.set_property_bool("fullscreen", false)
    mp.set_property_bool("ontop", true)
    mp.set_property_number("window-scale", 0.3)
    mp.set_property("geometry", "-24-24")
    mp.osd_message("画中画贴边已开启（再次点击还原）", 1500)
  else
    pip_active = false
    mp.set_property_bool("ontop", saved_ontop)
    mp.set_property_number("window-scale", saved_scale)
    if saved_geometry ~= "" then
      mp.set_property("geometry", saved_geometry)
    else
      mp.set_property("geometry", "50%:50%")
    end
    mp.osd_message("已还原正常窗口", 1500)
  end
end

mp.register_script_message("qy-toggle-pip", toggle_pip)
