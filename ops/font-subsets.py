"""Build the optional OFL typeface subsets from verified local font releases.

See public/font-licenses.txt for upstream URLs and notices. Extract only the
six *-Regular.ttf files to a separate directory, and use Python 3.11 with
fonttools==4.69.1 and brotli==1.2.1. This is not part of the app build.
Run python ops/font-subsets.py /path/to/originals public [family ...].
"""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
import sys
import hashlib
import logging

SOURCES = {
    'kai': ('LXGWWenKai', '2d73eea94ad808999d90c0000c239a84a33b09d4bc6ab6c5b8bbf1eda8a7fc8b'),
    'fangsong': ('ZhuqueFangsong', '558c62730844fe54ba220146ed62f859d4e2880188d92d985f8921c6e3743bc4'),
    'rounded': ('ResourceHanRoundedCN', '1c5c623f008eabef10c45135a48b01b46311f9369c28857355872cfe05f48dc0'),
    'hand': ('Xiaolai', 'e2f68daf0e72777a8cf58bc83de1b98634b251e537ddbfca24b0ae50d1802da2'),
    'xingkai': ('ZhiMangXing', '644e0cae9b40f0b10ab729a01bd32032e3973bac22be3dccae01bf6ae7fde969'),
    'weibei': ('MaShanZheng', '6d2546bb189c732a8ca29af9e22457b152387d158aa459e4ac2ce1e51788b7fb'),
}
SAMPLE = set(map(ord, '永 Ag'))
# Include both levels of GB 2312, common punctuation and Latin text.
TEXT = set().union(range(0x20,0x250), range(0x2000,0x2070), range(0x3000,0x3040),range(0xFF01,0xFF61),range(0xFFE0,0xFFE7))
TEXT.update(ord(s) for s in map(chr,range(0x4e00,0xa000)) if s.encode('gb2312', 'ignore'))

def build(key, files, out):
    source,digest=SOURCES[key]
    path=files / (source+'-Regular.ttf')
    if hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
        raise ValueError('Check upstream version for '+source)
    for suffix, chars in [('-sample',SAMPLE),('',TEXT)]:
        font=TTFont(path,recalcTimestamp=False)
        before=set(font.getBestCmap())
        options=subset.Options()
        options.hinting=False
        options.layout_features=['kern','liga','ccmp','mark','mkmk']
        options.name_IDs=[0,1,2,3,4,5,6,13,14]
        job=subset.Subsetter(options=options)
        job.populate(unicodes=chars)
        job.subset(font)
        name='Boundless '+key.title()+(' Sample' if suffix else '')
        names=font['name']
        names.names=[n for n in names.names if n.nameID not in (1,2,3,4,6,16,17)]
        for field,value in [(1,name),(2,'Regular'),(3,name+' Regular'),(4,name+' Regular'),(6,name.replace(' ','')+'-Regular')]:
            names.setName(value,field,3,1,0x409)
        font.flavor='woff2'
        dest=out / ('bn-'+key+suffix+'.woff2')
        font.save(dest)
        check=TTFont(dest)
        actual=set(check.getBestCmap())
        if actual != chars & before or not SAMPLE.issubset(actual):
            raise ValueError('Incomplete subset for '+name)
        print(dest.name,len(actual),dest.stat().st_size,hashlib.sha256(dest.read_bytes()).hexdigest()[:12],flush=True)

if __name__=='__main__':
    logging.getLogger('fontTools.subset').setLevel(logging.ERROR)
    for family in sys.argv[3:] or SOURCES:
        build(family,Path(sys.argv[1]),Path(sys.argv[2]))
