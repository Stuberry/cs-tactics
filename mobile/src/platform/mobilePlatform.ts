// iPadOS can advertise a desktop Safari user agent while running on a touch device.
export const isMobileApp = typeof navigator !== 'undefined' && (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
