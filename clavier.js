/* Codes et numéros validés dès le dernier caractère : le clavier du téléphone se ferme pendant la vérification
   et revient si le code est refusé.
   iPhone : un focus() lancé après la réponse du serveur n'ouvre pas le clavier. Le champ garde donc le focus et
   c'est inputmode="none" qui masque le clavier ; rendre la valeur d'origine le fait revenir.
   Android : l'inverse, il faut quitter le champ puis y revenir. */
(function(){
  var android=/Android/i.test(navigator.userAgent);
  function garder(ch){if(ch._im===undefined)ch._im=ch.getAttribute('inputmode')||'text'}
  function rendre(ch){garder(ch);if(ch.getAttribute('inputmode')!==ch._im)ch.setAttribute('inputmode',ch._im)}
  window.MHClavier={
    /* la vérification commence */
    masquer:function(ch){garder(ch);if(android)ch.blur();else ch.setAttribute('inputmode','none')},
    /* refusé : on ressaisit */
    rouvrir:function(ch){rendre(ch);if(document.activeElement!==ch)try{ch.focus({preventScroll:true})}catch(e){ch.focus()}},
    /* accepté, ou rien à ressaisir : le clavier reste fermé */
    fermer:function(ch){ch.blur();rendre(ch)}
  };
})();
