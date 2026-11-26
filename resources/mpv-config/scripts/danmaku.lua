-- danmaku.lua: Lua 5.1/5.2 compatible libass OSD overlay danmaku renderer
-- Renders pre-compiled ASS events via mp.create_osd_overlay("ass-events"),
-- never occupying sid or secondary-sid so primary + dual subtitle + danmaku coexist.

if type(mp.create_osd_overlay) ~= "function" then
  return
end

local overlay = mp.create_osd_overlay("ass-events")
overlay.res_x = 1920
overlay.res_y = 1080

local events = {}
local enabled = true
local MAX_VISIBLE = 80

local function clear_overlay()
  overlay:remove()
end

local function load_tsv(file_path)
  events = {}
  if not file_path or file_path == "" then
    clear_overlay()
    return
  end
  local f = io.open(file_path, "r")
  if not f then
    return
  end
  for line in f:lines() do
    local s, e, ass = line:match("^([^\t]+)\t([^\t]+)\t(.+)$")
    if s and e and ass then
      local start_sec = tonumber(s)
      local end_sec = tonumber(e)
      if start_sec and end_sec then
        events[#events + 1] = { s = start_sec, e = end_sec, ass = ass }
      end
    end
  end
  f:close()
end

local function lower_bound(t)
  local lo = 1
  local hi = #events
  local ans = hi + 1
  while lo <= hi do
    local mid = math.floor((lo + hi) / 2)
    if events[mid].s >= t then
      ans = mid
      hi = mid - 1
    else
      lo = mid + 1
    end
  end
  return ans
end

local function render_frame()
  if not enabled or #events == 0 then
    clear_overlay()
    return
  end
  local pos = mp.get_property_number("time-pos", nil)
  if not pos then
    return
  end
  local start_idx = lower_bound(pos - 16)
  local lines = {}
  for i = start_idx, #events do
    local ev = events[i]
    if ev.s > pos then
      break
    end
    if ev.e >= pos then
      lines[#lines + 1] = ev.ass
      if #lines >= MAX_VISIBLE then
        break
      end
    end
  end
  if #lines == 0 then
    clear_overlay()
  else
    overlay.data = table.concat(lines, "\n")
    overlay:update()
  end
end

local render_timer = mp.add_periodic_timer(0.05, render_frame)

mp.register_script_message("qy-danmaku-load", function(tsv_path)
  load_tsv(tsv_path)
  render_frame()
end)

mp.register_script_message("qy-danmaku-clear", function()
  events = {}
  clear_overlay()
end)

mp.register_script_message("qy-danmaku-enable", function(flag)
  enabled = (flag == "1" or flag == "true")
  if not enabled then
    clear_overlay()
  else
    render_frame()
  end
end)

mp.register_event("end-file", function()
  events = {}
  clear_overlay()
end)
