// Ordinal criteria keep lower priority signals from overruling higher ones.
export function rankUpdateQueue(queue, weights = {}) {
  const number = value => Math.max(0, Number(value) || 0)
  const criteria = [
    ['updateFinished',game=>Number(game.effectivePlaystate==='finished'||(game.effectivePlaystate==null&&game.playstate==='finished'))],
    ['updatePlaytime',game=>number(game.totalPlaytime??game.total_playtime)],
    ['updateFavorite',game=>Number(game.isFavorite===true||game.is_favorite===1)],
    ['updateRating',game=>number(game.personalRatingOverall??game.personal_rating_overall)],
    ['updateLikes',game=>number(game.likes??game.lewdcornerLikes)],
    ['updateViews',game=>number(game.views??game.lewdcornerViews)],
    ['updateTags',game=>Number(game.updateTagScore)||0],
  ].filter(([key])=>weights[key]>0).sort(([a],[b])=>weights[b]-weights[a])
  return queue.sort((a,b)=>{
    for(const [,signal] of criteria){const difference=signal(b)-signal(a);if(difference)return difference}
    return String(a.title||'').localeCompare(String(b.title||''),undefined,{sensitivity:'base'})||
      String(a.record_id??a.recordId??a.localRecordId).localeCompare(String(b.record_id??b.recordId??b.localRecordId),undefined,{numeric:true})
  })
}
