import re

from .core import digest

# v1 face, skin, hair, hair ink, eyes, glasses, smile, accessory, clothes,
# fabric, background and horizontal flip. The browser owns the SVG paths.
RECIPE = re.compile(r"[a-d]1:[0-3][0-5][0-9ab][0-7][0-3][0-4][0-4][0-5][0-4][0-8][0-9ab][01]")
SIZE = 192
RGB_BYTES = 3 * SIZE * SIZE


def guest_key(user_id):
    """The randomly assigned guest id seeds the art for the lifetime of the visit."""
    return "g" + digest("visitor-art/" + user_id)[:8]
