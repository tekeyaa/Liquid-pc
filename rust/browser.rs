// rustup target add wasm32-unknown-unknown
// node scripts/build-rust.cjs
use std::cell::RefCell;

#[no_mangle]
pub extern "C" fn sleep_setting(memory: bool, value: f64) -> f64 {
    let choices = if memory { [1024, 1536, 2048, 3072] } else { [5, 10, 20, 60] };
    if choices.iter().any(|&v| value == f64::from(v)) { value } else { 0.0 }
}

// Each cache has its own Wasm instance. Only slot numbers cross the boundary.
const CAP: usize = 300;
thread_local! {
    static ORDER: RefCell<[u16; CAP]> = const { RefCell::new([0; CAP]) };
}

#[no_mangle]
pub extern "C" fn reset_cache() {
    ORDER.with(|order| {
        for (i, slot) in order.borrow_mut().iter_mut().enumerate() {
            *slot = i as u16;
        }
    });
}

// A negative request allocates the least recently used slot.
#[no_mangle]
pub extern "C" fn touch(request: i32) -> i32 {
    ORDER.with(|order| {
        let mut slots = order.borrow_mut();
        let pos = if request < 0 { 0 } else {
            match slots.iter().position(|&id| i32::from(id) == request) {
                Some(i) => i,
                None => return -1,
            }
        };
        let id = slots[pos];
        slots[pos..].rotate_left(1);
        i32::from(id)
    })
}
// beta < beta.N < stable. Compare the release number before the channel.
#[no_mangle]
pub extern "C" fn newer(
    major: u32, minor: u32, patch: u32, channel: u32, build: u32,
    old_major: u32, old_minor: u32, old_patch: u32, old_channel: u32, old_build: u32,
) -> bool {
    (major, minor, patch, channel, build) >
        (old_major, old_minor, old_patch, old_channel, old_build)
}

// A renderer can serve multiple tabs. A protected tab keeps its process alive.
use std::collections::BTreeMap;

#[derive(Default)]
struct Process {
    mb: u32,
    newest: f64,
    protected: bool,
    ids: Vec<u32>,
}

#[derive(Default)]
struct Planner {
    processes: BTreeMap<u32, Process>,
    selected: Vec<u32>,
}

thread_local! {
    static PLANNER: RefCell<Planner> = RefCell::new(Planner::default());
}

#[no_mangle]
pub extern "C" fn begin_plan() {
    PLANNER.with(|p| *p.borrow_mut() = Planner::default());
}

#[no_mangle]
pub extern "C" fn add_tab(id: u32, pid: u32, mb: u32, last_active: f64) {
    if pid == 0 { return; }
    PLANNER.with(|p| {
        let mut planner = p.borrow_mut();
        let process = planner.processes.entry(pid).or_default();
        process.mb = process.mb.max(mb);
        process.protected |= !last_active.is_finite() || last_active < 0.0;
        process.newest = process.newest.max(last_active);
        process.ids.push(id);
    });
}

#[no_mangle]
pub extern "C" fn finish_plan(limit: f64) -> f64 {
    PLANNER.with(|p| {
        let mut planner = p.borrow_mut();
        let mut groups: Vec<_> = std::mem::take(&mut planner.processes).into_values().collect();
        let total: f64 = groups.iter().fold(0.0, |sum, g| sum + f64::from(g.mb));
        if !limit.is_finite() || limit <= 0.0 || total <= limit { return total; }
        groups.retain(|g| !g.protected && g.mb > 0);
        groups.sort_unstable_by(|a, b| a.newest.total_cmp(&b.newest)
            .then_with(|| a.ids[0].cmp(&b.ids[0])));
        let mut remaining = total;
        for group in groups {
            if remaining <= limit * 0.85 { break; }
            remaining -= f64::from(group.mb);
            planner.selected.extend(group.ids);
        }
        total
    })
}

#[no_mangle]
pub extern "C" fn next_tab() -> u32 {
    PLANNER.with(|p| p.borrow_mut().selected.pop().unwrap_or(0))
}
