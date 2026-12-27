from django.contrib import admin
from django.contrib.auth import get_user_model
from django.contrib.auth.admin import UserAdmin

from .models import Profile

User = get_user_model()


class ProfileInline(admin.StackedInline):
    model = Profile
    can_delete = False
    # The avatar is personal: staff see only that one exists, not the picture (it is kept outside the public media folder).
    fields = ('gender', 'height_cm', 'measurements', 'measurements_meta', 'avatar_status', 'avatar_updated_at')
    readonly_fields = ('avatar_status', 'avatar_updated_at')

    @admin.display(description='Avatar')
    def avatar_status(self, obj):
        return 'uploaded (private)' if obj and obj.avatar else '-'


class FitCheckUserAdmin(UserAdmin):
    inlines = [ProfileInline]
    list_display = ('username', 'email', 'is_staff', 'date_joined', 'has_avatar')

    @admin.display(boolean=True, description='Avatar')
    def has_avatar(self, user):
        return bool(getattr(getattr(user, 'profile', None), 'avatar', None))


admin.site.unregister(User)
admin.site.register(User, FitCheckUserAdmin)
