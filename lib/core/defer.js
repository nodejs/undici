'use strict'

function defer (callback) {
  Promise.resolve().then(callback)
}

module.exports = { defer }
