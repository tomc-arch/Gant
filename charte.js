/* Menu mobile : les sous-menus ne se déplient qu'au toucher du menu principal correspondant. */
(function(){
  var mq=window.matchMedia('(max-width:760px)');
  var items=[].slice.call(document.querySelectorAll('.nav>li.has-sub'));
  function closeAll(){items.forEach(function(li){li.classList.remove('sb-open');var a=li.querySelector(':scope>a');if(a)a.setAttribute('aria-expanded','false')})}
  items.forEach(function(li){
    var a=li.querySelector(':scope>a');if(!a)return;
    a.setAttribute('aria-expanded','false');
    a.addEventListener('click',function(e){
      if(!mq.matches)return;
      e.preventDefault();
      var open=!li.classList.contains('sb-open');
      closeAll();
      if(open){li.classList.add('sb-open');a.setAttribute('aria-expanded','true')}
    });
  });
  var b=document.getElementById('burger');
  if(b)b.addEventListener('click',closeAll);
  if(mq.addEventListener)mq.addEventListener('change',closeAll);
})();
