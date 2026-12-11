/* Menu mobile : les sous-menus sont repliés à l'arrivée et à chaque réouverture du menu (le dépliage au toucher est géré dans chaque page, classe .open). */
(function(){
  var items=[].slice.call(document.querySelectorAll('.nav>li.has-sub'));
  function closeAll(){items.forEach(function(li){li.classList.remove('open');var a=li.querySelector(':scope>a');if(a)a.setAttribute('aria-expanded','false')})}
  if(window.matchMedia('(max-width:760px)').matches)closeAll();
  var b=document.getElementById('burger');
  if(b)b.addEventListener('click',closeAll);
})();

/* Menu ordinateur : un seul titre souligné, avec une demi-seconde d'inertie quand on quitte un titre.
   Viser un autre titre souligne celui-ci tout de suite ; l'inertie ne joue que si l'on ne vise plus rien. */
(function(){
  var hdr=document.querySelector('header');if(!hdr)return;
  var links=[].slice.call(hdr.querySelectorAll('.nav a, .hl'));if(!links.length)return;
  var DELAY=500,cur=null,timer=null,ptr=null,foc=null,zone=null;
  function rest(){return hdr.querySelector('.nav>li>a[aria-current]')||hdr.querySelector('.hl[aria-current]')}
  function mainOf(a){var li=a.closest('.nav>li');return li&&li.querySelector(':scope>a')}
  var desk=window.matchMedia('(min-width:761px)');
  /* clavier ou souris : un focus laissé par un clic ne doit rien garder ouvert, un focus au clavier oui */
  var kbd=false,root=document.documentElement;
  function setKbd(v){if(kbd===v)return;kbd=v;root.classList.toggle('kbd',v);syncMo()}
  addEventListener('keydown',function(e){if(e.key==='Tab'||e.key==='ArrowDown'||e.key==='ArrowUp'||e.key==='Enter'||e.key===' ')setKbd(true)},true);
  addEventListener('mousedown',function(){setKbd(false)},true);
  addEventListener('touchstart',function(){setKbd(false)},{capture:true,passive:true});
  /* voile (classe mo) et déroulants : alignés sur l'état réel (survol, inertie, focus clavier), jamais sur un focus laissé par un clic */
  function syncMo(){
    if(!desk.matches)return;
    var on=!!(hdr.querySelector('.nav>li.has-sub:hover, .nav>li.sb-keep')||(kbd&&hdr.querySelector('.nav>li.has-sub:focus-within')));
    document.body.classList.toggle('mo',on);
  }
  function set(el){if(el===cur)return;cur=el;links.forEach(function(l){l.classList.toggle('u-on',l===el)});
    [].forEach.call(hdr.querySelectorAll('.nav>li.sb-keep'),function(li){li.classList.remove('sb-keep')});
    if(el&&el.closest('.sub')){var li=el.closest('.nav>li');if(li)li.classList.add('sb-keep')}
    syncMo()}   /* le déroulant reste ouvert pendant l'inertie d'un sous-titre */
  function refresh(){
    var d=ptr||foc;
    if(d){clearTimeout(timer);timer=null;set(d);return}
    var tgt=zone||rest();   /* sans titre visé : la zone du menu principal (marge d'un sous-menu) ou la rubrique courante */
    if(!timer&&cur!==tgt){timer=setTimeout(function(){timer=null;if(!(ptr||foc))set(zone||rest())},DELAY)}
  }
  hdr.addEventListener('mouseover',function(e){
    var t=e.target.closest&&e.target.closest('.nav a, .hl');
    var z=null;
    if(!t){var li=e.target.closest&&e.target.closest('.nav>li');z=li&&li.querySelector(':scope>a')}
    zone=null;ptr=t||null;
    if(!t&&z){
      /* marge autour d'un sous-titre : le sous-titre quitté garde son trait une demi-seconde (inertie), puis le menu principal le reprend */
      if(cur&&cur!==z&&cur.closest('.sub')&&cur.closest('.nav>li')===z.closest('.nav>li'))zone=z;else ptr=z;
    }
    refresh();
  });
  hdr.addEventListener('mouseleave',function(){ptr=null;zone=null;refresh();syncMo()});
  hdr.addEventListener('mouseover',function(){setTimeout(syncMo,0)});
  /* garde-fous : l'en-tête se masque sous le pointeur, la fenêtre perd le focus, retour arrière du navigateur */
  function release(){
    if(ptr&&!ptr.matches(':hover'))ptr=null;
    if(zone&&!zone.closest('.nav>li').matches(':hover'))zone=null;
    refresh();syncMo();
  }
  addEventListener('scroll',release,{passive:true});
  addEventListener('blur',function(){ptr=null;zone=null;refresh();syncMo()});
  document.documentElement.addEventListener('mouseleave',function(){ptr=null;zone=null;refresh();syncMo()});
  addEventListener('pageshow',function(e){if(e.persisted){ptr=null;zone=null;foc=null;if(document.activeElement&&document.activeElement.blur)document.activeElement.blur();refresh();syncMo()}});
  hdr.addEventListener('focusin',function(e){var t=e.target.closest&&e.target.closest('.nav a, .hl');foc=(t&&t.matches(':focus-visible'))?t:null;refresh();setTimeout(syncMo,0)});
  hdr.addEventListener('focusout',function(){foc=null;refresh();setTimeout(syncMo,0)});
  set(rest());
  syncMo();
  document.documentElement.classList.add('mu');
})();
