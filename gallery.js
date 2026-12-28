const controls=document.querySelector('.controls')
let slides=[...document.querySelectorAll('figure img')], index=0
function showPhoto(n){
  index=slides.length?(n+slides.length)%slides.length:0
  slides.forEach((photo,i)=>photo.hidden=i!==index)
  controls.style.display=slides.length<2?'none':'flex'
  controls.querySelector('span').textContent=(index+1)+' / '+slides.length
}
controls.querySelectorAll('button').forEach((button,i)=>button.onclick=()=>showPhoto(index+(i?1:-1)))
for(const slide of [...slides]){
  function discard(){
    slide.remove()
    slides=slides.filter(x=>x!==slide)
    showPhoto(index)
  }
  slide.onerror=discard
  if(slide.complete&&!slide.naturalWidth) discard()
}
