use core::panic::PanicInfo;

#[cfg(target_arch = "wasm32")]
#[global_allocator]
static ALLOCATOR: talc::wasm::WasmDynamicTalc = talc::wasm::new_wasm_dynamic_allocator();

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_info: &PanicInfo<'_>) -> ! {
  #[cfg(feature = "debug")]
  crate::debug(alloc::format!("WebAssembly panicked: {_info:#?}"));

  core::arch::wasm32::unreachable()
}

#[cfg(unix)]
#[panic_handler]
fn panic(_: &PanicInfo<'_>) -> ! {
  // SAFETY: abort takes no arguments and never unwinds across the C ABI.
  unsafe { libc::abort() }
}

#[cfg(unix)]
mod native {
  use core::alloc::{GlobalAlloc, Layout};
  use core::ptr;

  struct System;

  #[global_allocator]
  static ALLOCATOR: System = System;

  // SAFETY: Both paths honor the requested alignment and pair with free.
  unsafe impl GlobalAlloc for System {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
      if layout.align() <= align_of::<usize>() {
        // SAFETY: malloc provides at least word alignment for nonzero sizes.
        return unsafe { libc::malloc(layout.size()).cast() };
      }

      let mut ptr = ptr::null_mut();
      // SAFETY: The alignment is a power of two greater than the pointer size.
      if unsafe { libc::posix_memalign(&mut ptr, layout.align(), layout.size()) } != 0 {
        return ptr::null_mut();
      }

      ptr.cast()
    }

    unsafe fn dealloc(&self, ptr: *mut u8, _: Layout) {
      // SAFETY: The caller transfers a live allocation from this allocator.
      unsafe { libc::free(ptr.cast()) }
    }
  }
}
