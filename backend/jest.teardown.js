'use strict';
// Removes the scratch directory created by jest.setup.js.
const fs = require('fs');
const path = require('path');

module.exports = async () => {
    fs.rmSync(path.join(__dirname, '.jest-tmp'), { recursive: true, force: true });
};
