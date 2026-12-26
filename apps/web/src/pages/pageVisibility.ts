// A restored page can receive both pageshow and visibilitychange in either order.
// Read once per visible visit, and invalidate the previous read as soon as it ends.
export function observePageVisibility(change: (visible: boolean) => void) {
  let pageHidden = false;
  let last: boolean | undefined;
  function sync() {
    const visible = !pageHidden && !document.hidden;
    if (visible === last) return;
    last = visible;
    change(visible);
  }
  function hide() {
    pageHidden = true;
    sync();
  }
  function restore() {
    pageHidden = false;
    sync();
  }
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', restore);
  sync();
  return () => {
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', restore);
  };
}
