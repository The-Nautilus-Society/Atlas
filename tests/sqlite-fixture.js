import fs from 'node:fs'

export function waitForSchema(db, probe) {
  return new Promise((resolve, reject) => {
    db.serialize(() => db.get(probe, err => err ? reject(err) : resolve()))
  })
}

export async function closeFixture(db, dir) {
  if (db) await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()))
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
}
