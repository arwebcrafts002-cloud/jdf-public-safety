/* The old staff pages (admin-donations.html, admin-people.html, admin-email.html) forward to the one staff app.
   The old tab in the address (#founders, #square, #donors, ...) is kept and mapped by js/staff-app.js. */
(function () {
  var to = document.documentElement.getAttribute('data-to') || 'dashboard';
  var h = (location.hash || '').replace(/^#/, '');
  location.replace('admin.html#' + (h || to));
})();
