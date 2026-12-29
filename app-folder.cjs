'use strict';
// The name of the folder finished files go in, inside Videos and Downloads. New PCs get "LimeSauce". A PC that
// already has the old "Mission Control" folder keeps using it, so nothing is moved or split over two places.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OLD = 'Mission Control', NAME = 'LimeSauce';
function appFolder(home = os.homedir(), exists = fs.existsSync) {
  return ['Videos', 'Downloads'].some((d) => exists(path.join(home, d, OLD))) ? OLD : NAME;
}

module.exports = { appFolder, APP_FOLDER: appFolder() };
