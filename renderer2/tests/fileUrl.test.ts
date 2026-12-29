import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fmtHms, fileUrl } from '../src/lib/fileUrl.ts'

test('fmtHms formats hours only when needed', () => {
  assert.equal(fmtHms(21355), '5:55:55')
  assert.equal(fmtHms(59), '0:59')
  assert.equal(fmtHms(-3), '0:00')
})

test('fileUrl keeps the drive letter and encodes spaces', () => {
  assert.equal(fileUrl('C:\\Users\\g\\My Videos\\a.png'), 'file:///C:/Users/g/My%20Videos/a.png')
})
