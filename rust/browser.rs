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
