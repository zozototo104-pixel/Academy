import {expect,test} from 'bun:test'
import {parseAppealFinalScore} from '../../src/lib/appeal-final-score'
test('only explicit numeric values may be accepted as a final appeal score',()=>{
 for(const value of [null,undefined,'','  ',false,true,[],[0],{},NaN,Infinity,'Infinity','not a grade'])expect(parseAppealFinalScore(value)).toBeNull()
 for(const [value,numeric] of [[0,0],['0',0],[' 18.5 ',18.5],[42.25,42.25],[100,100],[110,110],[-3,-3]] as const)expect(parseAppealFinalScore(value)).toBe(numeric)
})
