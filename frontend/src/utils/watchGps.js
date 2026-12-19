// Renew a stalled device watch without invoking the nearby directory.
export function watchGps(onFix, onError, options, gps = navigator.geolocation) {
  let id, timer, latest = -1, generation = 0;
  function renew() {
    const current = ++generation;
    if (id != null) gps.clearWatch(id);
    arm();
    id = gps.watchPosition(pos => {
      if (current !== generation) return;
      const age = Date.now() - pos.timestamp;
      const fresh = age >= 0 && age <= 2000 && pos.timestamp > latest;
      if (fresh) {
        latest = pos.timestamp;
        arm();
      }
      onFix(pos, fresh);
    }, err => {
      if (current !== generation) return;
      if (err.code === 1) {
        clearTimeout(timer);
        generation++;
      }
      onError(err);
    }, options);
  }
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(renew, 30_000);
  }
  renew();
  return () => {
    generation++;
    clearTimeout(timer);
    if (id != null) gps.clearWatch(id);
  };
}
