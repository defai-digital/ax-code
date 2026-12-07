//! Dedicated native and Wasm ABI for the AX TUI width experiment.

#![cfg_attr(
    all(target_env = "musl", panic = "abort", not(debug_assertions), not(test)),
    no_std
)]

mod width;

use core::ptr;
use core::sync::atomic::{AtomicU32, Ordering};
use width::WidthMethod;

#[cfg(all(target_env = "musl", panic = "abort", not(debug_assertions), not(test)))]
mod musl_release {
    #[link(name = "c")]
    unsafe extern "C" {
        fn abort() -> !;
    }

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
        // SAFETY: The musl C runtime supplies abort, which never returns.
        unsafe { abort() }
    }
}

const BYTE_CAPACITY: u32 = 1024 * 1024;
const ITEM_CAPACITY: u32 = 4096;
// ABI 3 requires the current lease token for every operation on the buffers.
const ABI_VERSION: u32 = 3;

const OK: u32 = 0;
const INVALID_OPTIONS: u32 = 1;
const INVALID_RANGE: u32 = 2;
const INVALID_UTF8: u32 = 3;
const WORK_LIMIT_EXCEEDED: u32 = 4;

// Even generations are available. Each intervening odd generation is a unique
// ownership token. Stop at the final even value so an old token never recurs.
const LEASE_EXHAUSTED: u32 = u32::MAX - 1;
struct Lease(AtomicU32);

impl Lease {
    fn acquire(&self) -> u32 {
        let generation = self.0.load(Ordering::Relaxed);
        if generation & 1 != 0 || generation == LEASE_EXHAUSTED {
            return 0;
        }
        let token = generation + 1;
        match self
            .0
            .compare_exchange(generation, token, Ordering::Acquire, Ordering::Relaxed)
        {
            Ok(_) => token,
            Err(_) => 0,
        }
    }

    fn owns(&self, token: u32) -> bool {
        token & 1 != 0 && self.0.load(Ordering::Relaxed) == token
    }

    fn release(&self, token: u32) -> bool {
        if token & 1 == 0 || token == u32::MAX {
            return false;
        }
        self.0
            .compare_exchange(token, token + 1, Ordering::Release, Ordering::Relaxed)
            .is_ok()
    }
}

static LEASE: Lease = Lease(AtomicU32::new(0));
static mut INPUT: [u8; BYTE_CAPACITY as usize] = [0; BYTE_CAPACITY as usize];
static mut RANGES: [[u32; 2]; ITEM_CAPACITY as usize] = [[0; 2]; ITEM_CAPACITY as usize];
static mut WIDTHS: [u32; ITEM_CAPACITY as usize] = [0; ITEM_CAPACITY as usize];

#[unsafe(no_mangle)]
pub extern "C" fn kernelAbiVersion() -> u32 {
    ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn kernelByteCapacity() -> u32 {
    BYTE_CAPACITY
}

#[unsafe(no_mangle)]
pub extern "C" fn kernelItemCapacity() -> u32 {
    ITEM_CAPACITY
}

/// Acquire exclusive use of the buffers for this loaded library or Wasm instance.
#[unsafe(no_mangle)]
pub extern "C" fn kernelAcquire() -> u32 {
    LEASE.acquire()
}

/// Release the buffers.
///
/// # Safety
/// A valid token may only be released after all buffer accesses have finished.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernelRelease(token: u32) -> u32 {
    u32::from(LEASE.release(token))
}

/// Return the input buffer. Only the lease holder may dereference it.
#[unsafe(no_mangle)]
pub extern "C" fn kernelInput(token: u32) -> *mut u8 {
    if LEASE.owns(token) {
        (&raw mut INPUT).cast()
    } else {
        ptr::null_mut()
    }
}

/// Return the range buffer. Only the lease holder may dereference it.
#[unsafe(no_mangle)]
pub extern "C" fn kernelRanges(token: u32) -> *mut u32 {
    if LEASE.owns(token) {
        (&raw mut RANGES).cast()
    } else {
        ptr::null_mut()
    }
}

/// Return the widths buffer. Only the lease holder may read it.
#[unsafe(no_mangle)]
pub extern "C" fn kernelWidths(token: u32) -> *const u32 {
    if LEASE.owns(token) {
        (&raw const WIDTHS).cast()
    } else {
        ptr::null()
    }
}

/// Validate and measure one batch while holding the exclusive lease.
///
/// # Safety
/// The token holder must finish any other accesses before calling and must
/// keep the lease until this call returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernelMeasure(
    count: u32,
    byte_length: u32,
    tab_width: u32,
    method: u32,
    token: u32,
) -> u32 {
    let method = match method {
        0 => WidthMethod::Unicode,
        1 => WidthMethod::Wcwidth,
        2 => WidthMethod::NoZwj,
        _ => return INVALID_OPTIONS,
    };
    if count > ITEM_CAPACITY
        || byte_length > BYTE_CAPACITY
        || !(1..=255).contains(&tab_width)
        || !LEASE.owns(token)
    {
        return INVALID_OPTIONS;
    }

    // SAFETY: These distinct arrays are live for the module lifetime. The lease
    // excludes another owner, and the validated lengths fit each array.
    let (input, ranges, widths) = unsafe {
        (
            core::slice::from_raw_parts((&raw const INPUT).cast(), byte_length as usize),
            core::slice::from_raw_parts((&raw const RANGES).cast(), count as usize),
            core::slice::from_raw_parts_mut((&raw mut WIDTHS).cast(), count as usize),
        )
    };
    measure_batch(input, ranges, widths, tab_width, method)
}

fn measure_batch(
    input: &[u8],
    ranges: &[[u32; 2]],
    widths: &mut [u32],
    tab_width: u32,
    method: WidthMethod,
) -> u32 {
    let mut bytes_remaining = BYTE_CAPACITY;
    for &[offset, length] in ranges {
        let Some(end) = offset.checked_add(length) else {
            return INVALID_RANGE;
        };
        let Some(bytes) = input.get(offset as usize..end as usize) else {
            return INVALID_RANGE;
        };
        let Some(remaining) = bytes_remaining.checked_sub(length) else {
            return WORK_LIMIT_EXCEEDED;
        };
        bytes_remaining = remaining;
        if core::str::from_utf8(bytes).is_err() {
            return INVALID_UTF8;
        }
    }
    for (&[offset, length], result) in ranges.iter().zip(widths) {
        // SAFETY: The first pass validated the same immutable byte slices.
        let text = unsafe {
            core::str::from_utf8_unchecked(&input[offset as usize..(offset + length) as usize])
        };
        *result = width::measure(text, tab_width, method);
    }
    OK
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_suffix_preserves_every_width() {
        for (range, expected) in [
            ([u32::MAX, 1], INVALID_RANGE),
            ([2, 3], INVALID_RANGE),
            ([2, 1], INVALID_UTF8),
        ] {
            let mut widths = [42, 89];
            assert_eq!(
                measure_batch(
                    "a中".as_bytes(),
                    &[[0, 1], range],
                    &mut widths,
                    4,
                    WidthMethod::Unicode
                ),
                expected
            );
            assert_eq!(widths, [42, 89]);
        }
    }

    #[test]
    fn work_budget_counts_overlapping_ranges_before_publishing_widths() {
        let input = vec![b'a'; BYTE_CAPACITY as usize];
        let mut widths = [42, 89];
        assert_eq!(
            measure_batch(
                &input,
                &[[0, BYTE_CAPACITY], [0, 1]],
                &mut widths,
                4,
                WidthMethod::Unicode
            ),
            WORK_LIMIT_EXCEEDED
        );
        assert_eq!(widths, [42, 89]);
        assert_eq!(
            measure_batch(
                &input,
                &[[0, BYTE_CAPACITY - 1], [0, 1]],
                &mut widths,
                4,
                WidthMethod::Unicode
            ),
            OK
        );
        assert_eq!(widths, [BYTE_CAPACITY - 1, 1]);
    }

    #[test]
    fn one_owner_per_loaded_library() {
        let first = kernelAcquire();
        assert_ne!(first, 0);
        assert_eq!(
            std::thread::spawn(|| kernelAcquire())
                .join()
                .expect("test thread"),
            0
        );
        // SAFETY: This test acquired the only lease and has no active buffer accesses.
        assert_eq!(unsafe { kernelRelease(first) }, 1);
        let second = kernelAcquire();
        assert_ne!(second, 0);
        assert_ne!(first, second);
        // SAFETY: The stale token cannot use or release this test's active lease.
        unsafe {
            assert_eq!(kernelRelease(first), 0);
            assert!(kernelInput(first).is_null());
            assert!(kernelRanges(first).is_null());
            assert!(kernelWidths(first).is_null());
            assert_eq!(kernelMeasure(0, 0, 4, 0, first), INVALID_OPTIONS);
            assert_eq!(kernelMeasure(0, 0, 4, 0, second), OK);
            assert_eq!(kernelRelease(second), 1);
        }
    }

    #[test]
    fn lease_generation_exhaustion_cannot_reissue_an_old_token() {
        let lease = Lease(AtomicU32::new(LEASE_EXHAUSTED - 2));
        let token = lease.acquire();
        assert_eq!(token, LEASE_EXHAUSTED - 1);
        assert!(lease.release(token));
        assert!(!lease.release(token));
        assert!(!lease.release(u32::MAX));
        assert_eq!(lease.acquire(), 0);
    }
}
