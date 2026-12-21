import { expect, it } from 'bun:test'
import { join } from 'node:path'

it.skipIf(process.platform !== 'darwin')('decodes and clips the iOS caster and inset hole before and after resize', async () => {
  const renderer = await Bun.file(join(import.meta.dir, '../../src/native/renderers/ios.swift')).text()
  const start = renderer.indexOf('struct STXBoxShadow: Codable {')
  const end = renderer.indexOf('struct STXShadowOffset:', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const program = `
import Foundation
import QuartzCore
${renderer.slice(start, end)}
let json = #"[{"offsetX":2,"offsetY":0,"spreadDistance":1},{"offsetX":0,"offsetY":1,"inset":true,"blurRadius":6}]"#
let shadows = try JSONDecoder().decode([STXBoxShadow].self, from: Data(json.utf8))
let outer = CAShapeLayer(), inner = CAShapeLayer()
for width: CGFloat in [100, 152] {
    let box = CGRect(x: 0, y: 0, width: width, height: 60)
    shadows[0].layout(outer, in: box, radius: 8)
    shadows[1].layout(inner, in: box, radius: 8)
    let outMask = (outer.mask as! CAShapeLayer).path!
    let inMask = (inner.mask as! CAShapeLayer).path!
    let rim = CGPoint(x: outer.bounds.midX + width / 2 + 2, y: outer.bounds.midY)
    precondition(outMask.contains(rim, using: .evenOdd) && outer.path!.contains(rim))
    precondition(!outMask.contains(CGPoint(x: outer.bounds.midX, y: outer.bounds.midY), using: .evenOdd))
    let center = CGPoint(x: inner.bounds.midX, y: inner.bounds.midY)
    precondition(inMask.contains(center) && !inner.shadowPath!.contains(center))
    precondition(inner.shadowPath!.contains(CGPoint(x: 1, y: 1)))
    precondition(inner.shadowRadius == 3 && inner.shadowOffset.height == 1)
}
`
  const result = Bun.spawnSync(['xcrun', 'swift', '-'], { stdin: Buffer.from(program), stdout: 'pipe', stderr: 'pipe' })
  expect(result.stderr.toString()).toBe('')
  expect(result.exitCode).toBe(0)
}, 30_000)
