'use strict';

function createWindowMoveGate({ quietMs = 160, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let busy = false;
  let timer = null;
  let onIdle = () => {};

  return {
    setOnIdle(callback) {
      onIdle = typeof callback === 'function' ? callback : () => {};
    },
    begin() {
      busy = true;
      if (timer !== null) clearTimer(timer);
      timer = setTimer(() => {
        timer = null;
        busy = false;
        onIdle();
      }, quietMs);
    },
    isBusy() { return busy; },
    flush() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      busy = false;
      onIdle();
    },
  };
}

module.exports = { createWindowMoveGate };
