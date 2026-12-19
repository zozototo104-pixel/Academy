import { expect, test } from 'bun:test'
import { guidedLiftFrame } from '../../src/components/campus/guided-lift'

test('guest crosses the threshold only when the doors are open', () => {
  expect(guidedLiftFrame(0).open).toBe(0)
  expect(guidedLiftFrame(1.25)).toMatchObject({ stage: 'entering', open: 1, walking: true, floor: 0 })
  expect(guidedLiftFrame(1.25).z).toBeLessThan(1.39)
  expect(guidedLiftFrame(2.5)).toMatchObject({ stage: 'pressing', arm: 1, walking: false, floor: 0 })
  expect(guidedLiftFrame(4.25)).toMatchObject({ stage: 'riding', open: 0, arm: 0, walking: false, floor: 1 })
  expect(guidedLiftFrame(5.99)).toMatchObject({ stage: 'exiting', open: 1, walking: true, floor: 2 })
  expect(guidedLiftFrame(7.1).z).toBeGreaterThan(1.39)
  expect(guidedLiftFrame(7.1).done).toBeTrue()
})
