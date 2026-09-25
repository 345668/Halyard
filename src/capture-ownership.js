// One audio pipeline, independent consumers. Releasing one owner must never
// stop capture still requested by another. Transitions are serialized.
function createCaptureOwnership({ setCapturing, publish = () => {} }) {
  const owners = { core: false, notetaker: false };
  const requested = { ...owners }, versions = { core: 0, notetaker: 0 };
  let queue = Promise.resolve();
  const draining = new Set();
  const snapshot = () => ({ core: owners.core, notetaker: owners.notetaker, active: owners.core || owners.notetaker });
  function change(owner, value) {
    if (!Object.hasOwn(owners, owner)) return Promise.reject(new Error('Unknown capture owner.'));
    requested[owner] = value === true;
    const version = ++versions[owner];
    queue = queue.catch(() => {}).then(async () => {
      const previous = owners[owner], before = snapshot().active;
      owners[owner] = value === true;
      const target = snapshot().active;
      if (before && !target) draining.add(owner);
      try {
        if (target !== before) {
          const active = await setCapturing(target);
          if (target && !active) throw new Error('Audio could not start. Check Settings → Audio and microphone permissions.');
        }
        publish(snapshot()); return snapshot();
      } catch (e) { owners[owner] = previous; if (versions[owner] === version) requested[owner] = previous; publish(snapshot()); throw e; }
      finally { draining.delete(owner); }
    });
    return queue;
  }
  return { snapshot, requested: () => ({ ...requested, active: requested.core || requested.notetaker }), accepts: owner => owners[owner] || draining.has(owner), set: change, toggle: owner => change(owner, !requested[owner]), settled: () => queue };
}
module.exports = { createCaptureOwnership };
