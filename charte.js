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

/* Menu ordinateur : un seul titre souligné, avec une demi-seconde d'inertie quand on quitte un titre.
   Viser un autre titre souligne celui-ci tout de suite ; l'inertie ne joue que si l'on ne vise plus rien. */
(function(){
  var hdr=document.querySelector('header');if(!hdr)return;
  var links=[].slice.call(hdr.querySelectorAll('.nav a, .hl'));if(!links.length)return;
  var DELAY=500,cur=null,timer=null,ptr=null,foc=null;
  function rest(){return hdr.querySelector('.nav>li>a[aria-current]')||hdr.querySelector('.hl[aria-current]')}
  function mainOf(a){var li=a.closest('.nav>li');return li&&li.querySelector(':scope>a')}
  function set(el){if(el===cur)return;cur=el;links.forEach(function(l){l.classList.toggle('u-on',l===el)});
    [].forEach.call(hdr.querySelectorAll('.nav>li.sb-keep'),function(li){li.classList.remove('sb-keep')});
    if(el&&el.closest('.sub')){var li=el.closest('.nav>li');if(li)li.classList.add('sb-keep')}}   /* le déroulant reste ouvert pendant l'inertie d'un sous-titre */
  function refresh(){
    var d=ptr||foc;
    if(d){clearTimeout(timer);timer=null;set(d);return}
    if(!timer&&cur!==rest()){timer=setTimeout(function(){timer=null;if(!(ptr||foc))set(rest())},DELAY)}
  }
  hdr.addEventListener('mouseover',function(e){
    var t=e.target.closest&&e.target.closest('.nav a, .hl');
    if(!t){var li=e.target.closest&&e.target.closest('.nav>li');t=li&&li.querySelector(':scope>a')}
    ptr=t||null;refresh();
  });
  hdr.addEventListener('mouseleave',function(){ptr=null;refresh()});
  hdr.addEventListener('focusin',function(e){var t=e.target.closest&&e.target.closest('.nav a, .hl');foc=(t&&t.matches(':focus-visible'))?t:null;refresh()});
  hdr.addEventListener('focusout',function(){foc=null;refresh()});
  set(rest());
  document.documentElement.classList.add('mu');
})();
