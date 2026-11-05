"""HTML is untrusted, including revisions created before this release."""
import bleach

TAGS = ['p','br','b','strong','i','em','u','h1','h2','h3','ul','ol','li',
        'blockquote','pre','code','table','thead','tbody','tr','th','td','a','div','span']
ATTRS = {'a': ['href', 'title'], 'pre': ['data-lang'], 'code': ['data-lang']}


def clean(html):
    return bleach.clean(html or '', tags=TAGS, attributes=ATTRS,
                        protocols=['http','https','mailto'], strip=True)
