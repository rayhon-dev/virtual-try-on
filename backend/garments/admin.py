from django.contrib import admin
from django.utils.html import format_html, format_html_join

from .models import Garment


@admin.register(Garment)
class GarmentAdmin(admin.ModelAdmin):
    list_display = ('thumb', 'name', 'slug', 'type', 'gender', 'design_fit', 'is_published', 'updated_at')
    list_display_links = ('thumb', 'name')
    list_filter = ('is_published', 'type', 'gender', 'design_fit', 'category')
    search_fields = ('name', 'slug')
    prepopulated_fields = {'slug': ('name',)}  # the slug fills itself while the name is typed
    list_editable = ('is_published',)
    readonly_fields = ('thumb_large', 'size_chart_html', 'created_by', 'created_at', 'updated_at')
    fieldsets = (
        (None, {'fields': ('name', 'slug', 'is_published', 'thumb_large', 'image')}),
        ('Details', {'fields': ('category', 'type', 'gender', 'design_fit', 'sleeve_type', 'color')}),
        ('Size chart (cm)', {'fields': ('size_chart_html',)}),
        ('Full record (used by the dressing room; edit only if you know what it does)', {'fields': ('data',), 'classes': ('collapse',)}),
        ('Info', {'fields': ('created_by', 'created_at', 'updated_at')}),
    )
    change_list_template = 'admin/garments/garment/change_list.html'
    actions = ['publish', 'unpublish']

    @admin.display(description='')
    def thumb(self, obj):
        if obj.image:
            return format_html('<img src="{}" style="height:48px;border-radius:4px;">', obj.image.url)
        return '-'

    @admin.display(description='Picture')
    def thumb_large(self, obj):
        if obj.pk and obj.image:
            return format_html('<img src="{}" style="max-height:260px;border-radius:6px;background:#eee;">', obj.image.url)
        return '-'

    @admin.display(description='Sizes')
    def size_chart_html(self, obj):
        rows = obj.size_table() if obj.pk else []
        if not rows:
            return 'No size chart yet.'
        fields = sorted({k for _, v in rows for k in v})
        head = format_html_join('', '<th style="padding:2px 10px;text-align:right;">{}</th>', ((f,) for f in fields))
        body = format_html_join(
            '', '<tr><td style="padding:2px 10px;"><b>{}</b></td>{}</tr>',
            ((label, format_html_join('', '<td style="padding:2px 10px;text-align:right;">{}</td>', ((v.get(f, '-'),) for f in fields))) for label, v in rows))
        return format_html('<table><tr><th></th>{}</tr>{}</table>', head, body)

    def save_model(self, request, obj, form, change):
        if not change and not obj.created_by_id:
            obj.created_by = request.user
        super().save_model(request, obj, form, change)

    @admin.action(description='Publish selected garments')
    def publish(self, request, queryset):
        self.message_user(request, f'{queryset.update(is_published=True)} garment(s) published.')

    @admin.action(description='Unpublish selected garments')
    def unpublish(self, request, queryset):
        self.message_user(request, f'{queryset.update(is_published=False)} garment(s) hidden from users.')
