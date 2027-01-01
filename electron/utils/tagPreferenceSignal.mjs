// One bounded signal for catalog recommendations and Update Queue.
export function tagPreferenceScores(rows=[]){
  const scores=new Map()
  for(const row of rows){
    const score=Math.min(1,row.rating/5+(row.favorite&&row.rating>=0?.5:0))
    if(score)scores.set(row.tag,score)
  }
  return scores
}
// Average the expressly rated/favorited tags only. Unrated tags are neutral,
// and a title with many preferred tags cannot accumulate an unbounded bonus.
export function explicitTagSignal(tokens,scores) {
  let sum=0,count=0
  for (const token of tokens) {
    const score=scores.get(token)
    if (score) { sum+=score; count++ }
  }
  return count ? sum/count : 0
}
