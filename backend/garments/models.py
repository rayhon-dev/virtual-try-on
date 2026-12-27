from django.conf import settings
from django.db import models


def garment_image_path(instance, filename):
    return f'garments/{instance.slug}/{filename}'


class Garment(models.Model):
    """One catalogue garment, as prepared in the garment studio (admin.html).

    The few fields people search/filter by are real columns; the complete record that the browser code works with
    (refPose, anchors, neckFront, sizes ...) is kept untouched in `data`, so the dressing room needs no changes to
    its logic: the API returns exactly the object the browser used to read from IndexedDB.
    """

    slug = models.SlugField(max_length=120, unique=True, help_text='The garment id used by the browser code.')
    name = models.CharField(max_length=200)
    category = models.CharField(max_length=40, blank=True)
    type = models.CharField(max_length=40, blank=True)
    gender = models.CharField(max_length=20, blank=True)
    design_fit = models.CharField(max_length=20, blank=True)
    sleeve_type = models.CharField(max_length=20, blank=True)
    color = models.CharField(max_length=20, blank=True)
    image = models.ImageField(upload_to=garment_image_path, null=True, blank=True, help_text='The cut-out garment (PNG).')
    data = models.JSONField(default=dict, blank=True, help_text='The full garment record used by the dressing room.')
    is_published = models.BooleanField(default=True, help_text='Unpublished garments are visible to admins only.')
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at']

    def __str__(self):
        return self.name or self.slug

    # --- the record the browser expects -----------------------------------------------------------------
    def record(self, image_url=None):
        """The garment object for the frontend: the stored record plus the columns (which win) and the image URL."""
        rec = dict(self.data or {})
        rec.update({
            'id': self.slug, 'name': self.name, 'category': self.category, 'type': self.type, 'gender': self.gender,
            'designFit': self.design_fit, 'sleeveType': self.sleeve_type, 'color': self.color,
        })
        rec = {k: v for k, v in rec.items() if v not in ('', None) or k in ('id', 'name')}
        if image_url is None and self.image:
            image_url = self.image.url
        if image_url:
            rec['image'] = image_url
        return rec

    def sync_columns_from_data(self):
        """Fill the searchable columns from `data` (used when the studio saves a whole record)."""
        d = self.data or {}
        self.name = d.get('name', self.name) or self.name
        self.category = d.get('category', self.category) or ''
        self.type = d.get('type', self.type) or ''
        self.gender = d.get('gender', self.gender) or ''
        self.design_fit = d.get('designFit', self.design_fit) or ''
        self.sleeve_type = d.get('sleeveType', self.sleeve_type) or ''
        self.color = d.get('color', self.color) or ''

    def size_table(self):
        """[(label, {field: value})] from data['sizes'] in the chart order (for the admin page)."""
        sizes = (self.data or {}).get('sizes') or {}
        order = (self.data or {}).get('sizeOrder') or list(sizes)
        return [(label, sizes[label]) for label in order if isinstance(sizes.get(label), dict)]
